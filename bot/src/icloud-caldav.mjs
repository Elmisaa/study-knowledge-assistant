import { SaxesParser } from 'saxes';

const DAV = 'DAV:';
const CAL = 'urn:ietf:params:xml:ns:caldav';
const APPLE_CALDAV = 'https://caldav.icloud.com/';
const MAX_BYTES = 512 * 1024;

export function appleUrl(value, base = APPLE_CALDAV) {
  const url = new URL(value, base);
  if (url.protocol !== 'https:' || !/^(?:p\d+-)?caldav\.icloud\.com$/.test(url.hostname)
    || url.port || url.username || url.password || url.search || url.hash) {
    throw new Error('Invalid iCloud CalDAV address');
  }
  return url;
}

async function smallText(response) {
  if (Number(response.headers.get('content-length')) > MAX_BYTES) {
    await response.body?.cancel();
    throw new Error('iCloud CalDAV response exceeds size limit');
  }
  const reader = response.body?.getReader();
  if (!reader) return '';
  const decoder = new TextDecoder();
  let output = '';
  let bytes = 0;
  try {
    for (;;) {
      const { value, done } = await reader.read();
      if (done) return output + decoder.decode();
      bytes += value.byteLength;
      if (bytes > MAX_BYTES) {
        await reader.cancel();
        throw new Error('iCloud CalDAV response exceeds size limit');
      }
      output += decoder.decode(value, { stream: true });
    }
  } finally {
    reader.releaseLock();
  }
}

function multistatus(input) {
  const parser = new SaxesParser({ xmlns: true });
  const root = { children: [] };
  const stack = [root];
  parser.on('doctype', () => { throw new Error('Unsupported iCloud XML document type'); });
  parser.on('opentag', ({ local, uri, attributes }) => {
    if (stack.length > 24) throw new Error('iCloud XML nesting exceeds limit');
    const tag = { local, uri, attributes, children: [], text: '' };
    stack.at(-1).children.push(tag);
    stack.push(tag);
  });
  const append = (value) => { stack.at(-1).text += value; };
  parser.on('text', append);
  parser.on('cdata', append);
  parser.on('closetag', () => stack.pop());
  parser.write(input).close();
  const [body] = root.children;
  if (body?.local !== 'multistatus' || body.uri !== DAV) throw new Error('Invalid iCloud CalDAV response');
  return body.children.filter(({ uri, local }) => uri === DAV && local === 'response');
}

function child(node, uri, local) {
  return node?.children.find((entry) => entry.uri === uri && entry.local === local);
}

function propfindBody(properties) {
  return `<?xml version="1.0" encoding="utf-8"?><d:propfind xmlns:d="${DAV}" xmlns:c="${CAL}"><d:prop>${properties}</d:prop></d:propfind>`;
}

export function caldavClient(username, password, fetcher = fetch) {
  if (username.includes(':') || username.length > 320 || password.length > 128) throw new Error('Invalid iCloud credentials');
  const authorization = 'Basic ' + btoa(String.fromCharCode(...new TextEncoder().encode(username + ':' + password)));

  async function request(method, address, { data, headers = {} } = {}) {
    let url = appleUrl(address);
    const originalPath = url.pathname;
    for (let redirects = 0; redirects < 3; redirects += 1) {
      const response = await fetcher(url.href, {
        method, redirect: 'manual', signal: AbortSignal.timeout(6500),
        headers: { Authorization: authorization, ...headers }, body: data,
      });
      if (![301, 302, 307, 308].includes(response.status)) return { response, url };
      const location = response.headers.get('Location');
      await response.body?.cancel();
      if (!location) throw new Error('iCloud redirect omitted its destination');
      url = appleUrl(location, url);
      if (method === 'PUT' && url.pathname !== originalPath) throw new Error('iCloud redirect changed the event path');
    }
    throw new Error('Too many iCloud redirects');
  }

  async function xml(method, address, data, depth) {
    const { response, url } = await request(method, address, {
      data, headers: { Depth: String(depth), 'Content-Type': 'application/xml; charset=utf-8' },
    });
    if (response.status !== 207) {
      await response.body?.cancel();
      throw new Error(`iCloud CalDAV: HTTP ${response.status}`);
    }
    return multistatus(await smallText(response)).map((entry) => {
      const properties = entry.children
        .filter((tag) => tag.uri === DAV && tag.local === 'propstat' && /^HTTP\/\S+ 200\b/.test(child(tag, DAV, 'status')?.text.trim() ?? ''))
        .flatMap((tag) => child(tag, DAV, 'prop')?.children ?? []);
      return {
        href: child(entry, DAV, 'href')?.text.trim(),
        get: (uri, name) => properties.find((tag) => tag.uri === uri && tag.local === name),
        base: url,
      };
    });
  }

  return {
    propfind: (address, properties, depth = 0) => xml('PROPFIND', address, propfindBody(properties), depth),
    report: (address, from, until) => xml('REPORT', address, `<?xml version="1.0" encoding="utf-8"?>
<c:calendar-query xmlns:d="${DAV}" xmlns:c="${CAL}">
<d:prop><d:getetag/><c:calendar-data><c:expand start="${from}" end="${until}"/></c:calendar-data></d:prop>
<c:filter><c:comp-filter name="VCALENDAR"><c:comp-filter name="VEVENT"><c:time-range start="${from}" end="${until}"/></c:comp-filter></c:comp-filter></c:filter>
</c:calendar-query>`, 1),
    async read(address) {
      const { response } = await request('GET', address, { headers: { Accept: 'text/calendar' } });
      if (!response.ok) {
        await response.body?.cancel();
        throw new Error(`iCloud event read: HTTP ${response.status}`);
      }
      return { data: await smallText(response), version: response.headers.get('ETag') };
    },
    async write(address, data, version) {
      const headers = { 'Content-Type': 'text/calendar; charset=utf-8',
        ...(version ? { 'If-Match': version } : { 'If-None-Match': '*' }) };
      const { response } = await request('PUT', address, { data, headers });
      await response.body?.cancel();
      return response.status;
    },
  };
}

export async function discoverIcloudCalendars(username, password, fetcher = fetch) {
  const client = caldavClient(username, password, fetcher);
  const [principal] = await client.propfind(APPLE_CALDAV, '<d:current-user-principal/>');
  const principalLink = child(principal?.get(DAV, 'current-user-principal'), DAV, 'href')?.text.trim();
  if (!principalLink) throw new Error('iCloud did not return the account calendar service');
  const [collection] = await client.propfind(appleUrl(principalLink, principal.base), '<c:calendar-home-set/>');
  const home = child(collection?.get(CAL, 'calendar-home-set'), DAV, 'href')?.text.trim();
  if (!home) throw new Error('iCloud did not return a calendar collection');
  const entries = await client.propfind(appleUrl(home, collection.base),
    '<d:displayname/><d:resourcetype/><c:supported-calendar-component-set/><d:current-user-privilege-set/>', 1);
  return entries.flatMap((entry) => {
    if (!entry.href || !child(entry.get(DAV, 'resourcetype'), CAL, 'calendar')) return [];
    const components = entry.get(CAL, 'supported-calendar-component-set');
    if (components && !components.children.some((tag) => tag.local === 'comp' && tag.attributes.name?.value === 'VEVENT')) return [];
    const privileges = entry.get(DAV, 'current-user-privilege-set');
    if (privileges && !privileges.children.some((tag) => ['all', 'write', 'write-content', 'bind']
      .some((right) => child(tag, DAV, right)))) return [];
    const url = appleUrl(entry.href, entry.base);
    if (!url.pathname.endsWith('/')) url.pathname += '/';
    return [{ label: entry.get(DAV, 'displayname')?.text.trim() || 'Календарь iCloud', url: url.href }];
  });
}

export const namespaces = { DAV, CAL };
