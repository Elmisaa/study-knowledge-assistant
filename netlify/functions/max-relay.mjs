import { timingSafeEqual } from 'node:crypto';
import { request as httpsRequest } from 'node:https';
import { getCACertificates } from 'node:tls';
import { MAX_AUDIO_BYTES, MAX_IMAGE_BYTES } from '../../bot/src/media.mjs';
import { MAX_API, maxMediaUrl } from '../../bot/src/max.mjs';

const MAX_JSON_BYTES = 64 * 1024;

function authorized(request, secret) {
  if (!secret) return false;
  const expected = Buffer.from(`Bearer ${secret}`);
  const actual = Buffer.from(request.headers.get('Authorization') ?? '');
  return actual.length === expected.length && timingSafeEqual(actual, expected);
}

function upstream(url, options, limit) {
  return new Promise((resolve, reject) => {
    const request = httpsRequest(url, { ...options, signal: AbortSignal.timeout(12_000) }, (response) => {
      const type = response.headers['content-type'] ?? 'application/octet-stream';
      if (Number(response.headers['content-length']) > limit) {
        response.destroy();
        resolve(new Response(null, { status: 413 }));
        return;
      }
      const parts = [];
      let length = 0;
      response.on('data', (chunk) => {
        length += chunk.length;
        if (length > limit) {
          response.destroy();
          resolve(new Response(null, { status: 413 }));
          return;
        }
        parts.push(chunk);
      });
      response.on('error', reject);
      response.on('end', () => {
        const status = response.statusCode;
        if (status >= 300 && status < 400) {
          // Signed media redirects are handled only after checking the destination.
          const location = response.headers.location;
          resolve(new Response(null, { status, headers: location ? { Location: location } : {} }));
          return;
        }
        const body = [204, 205].includes(status) ? null : Buffer.concat(parts);
        resolve(new Response(body, {
          status, headers: { 'Content-Type': type, 'Cache-Control': 'no-store' },
        }));
      });
    });
    request.on('error', reject);
    request.end(options.body);
  });
}

export async function maxRelay(request, env, callUpstream = upstream) {
  if (request.method !== 'POST') return new Response(null, { status: 405 });
  if (!authorized(request, env.MAX_RELAY_SECRET)) return new Response(null, { status: 403 });
  if (!env.MAX_TOKEN || !env.MAX_CA_PEM) return new Response(null, { status: 503 });
  let payload;
  try {
    const text = await request.text();
    if (text.length > 8192) return new Response(null, { status: 413 });
    payload = JSON.parse(text);
  } catch {
    return new Response(null, { status: 400 });
  }

  const ca = [...getCACertificates('default'), env.MAX_CA_PEM.replaceAll('\\n', '\n')];
  const media = payload?.operation;
  if (media === 'audio' || media === 'image') {
    let url;
    try {
      url = maxMediaUrl(payload.url, media);
    } catch {
      return new Response(null, { status: 400 });
    }
    try {
      for (let attempt = 0; attempt < 3; attempt += 1) {
        const response = await callUpstream(url, { method: 'GET', ca }, media === 'image' ? MAX_IMAGE_BYTES : MAX_AUDIO_BYTES);
        const location = response.headers.get('Location');
        if (response.status < 300 || response.status >= 400 || !location) return response;
        url = maxMediaUrl(new URL(location, url), media);
      }
    } catch {
      return new Response(null, { status: 502 });
    }
    return new Response(null, { status: 502 });
  }

  const { operation, query, body } = payload ?? {};
  const url = new URL(MAX_API);
  if (operation === 'messages' && /^[1-9]\d{0,18}$/.test(query?.user_id ?? '')
    && typeof body?.text === 'string' && body.text.length <= 4000) {
    url.pathname = '/messages';
    url.searchParams.set('user_id', query.user_id);
    url.searchParams.set('disable_link_preview', 'true');
  } else if (operation === 'answers' && typeof query?.callback_id === 'string'
    && query.callback_id.length > 0 && query.callback_id.length <= 1024 && typeof body?.notification === 'string') {
    url.pathname = '/answers';
    url.searchParams.set('callback_id', query.callback_id);
  } else {
    return new Response(null, { status: 400 });
  }

  try {
    const response = await callUpstream(url, {
      method: 'POST',
      ca,
      headers: { Authorization: env.MAX_TOKEN, 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    }, MAX_JSON_BYTES);
    // API credentials are only sent to the fixed API origin.
    if (response.status >= 300 && response.status < 400) return new Response(null, { status: 502 });
    return response;
  } catch {
    return new Response(null, { status: 502 });
  }
}

export default (request) => maxRelay(request, process.env);
export const config = { path: '/api/max-relay' };
