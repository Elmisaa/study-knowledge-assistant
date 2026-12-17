import assert from 'node:assert/strict';
import test from 'node:test';
import ICAL from 'ical.js';
import { discoverIcloudCalendars } from '../src/icloud-caldav.mjs';
import { icloudCalendar } from '../src/icloud-calendar.mjs';
import { agendaRange, prepareMove, scheduleActions } from '../src/planning.mjs';

const collection = 'https://p01-caldav.icloud.com/101/calendars/study/';
const config = { ICLOUD_USERNAME: 'student@example.test', ICLOUD_APP_PASSWORD: 'test-secret', ICLOUD_CALENDAR_URL: collection };
const home = '/101/calendars/';
const eventPath = collection + 'review.ics';
const date = '2026-12-18';
const timeZone = 'Europe/Moscow';
const event = { kind: 'event', title: 'Репетиция', due: date, time: '16:00' };
const dates = { today: date, endOfWeek: '2026-12-20' };

function xml(...responses) {
  return new Response(`<d:multistatus xmlns:d="DAV:" xmlns:c="urn:ietf:params:xml:ns:caldav">${responses.join('')}</d:multistatus>`,
    { status: 207 });
}

function props(href, content) {
  return `<d:response><d:href>${href}</d:href><d:propstat><d:prop>${content}</d:prop>
  <d:status>HTTP/1.1 200 OK</d:status></d:propstat></d:response>`;
}

function resource(data, version = '"v1"') {
  return props(home + 'study/review.ics', `<d:getetag>${version}</d:getetag><c:calendar-data><![CDATA[${data}]]></c:calendar-data>`);
}

function ics(...lines) {
  return ['BEGIN:VCALENDAR', 'VERSION:2.0', ...lines, 'END:VCALENDAR', ''].join('\r\n');
}

const single = ics('BEGIN:VEVENT', 'UID:review', 'DTSTAMP:20261217T060000Z',
  'DTSTART:20261218T130000Z', 'DTEND:20261218T140000Z', 'SUMMARY:Репетиция', 'LOCATION:Кабинет 12', 'END:VEVENT');

test('iCloud открывает только подходящие CalDAV-календари и не отправляет пароль при стороннем перенаправлении', async () => {
  const calls = [];
  const calendars = await discoverIcloudCalendars(config.ICLOUD_USERNAME, config.ICLOUD_APP_PASSWORD, async (url, request) => {
    calls.push([url, request.method, request.headers.Depth]);
    assert.equal(request.headers.Authorization, 'Basic ' + btoa('student@example.test:test-secret'));
    if (calls.length === 1) return new Response(null, { status: 302, headers: { Location: 'https://p01-caldav.icloud.com/' } });
    if (calls.length === 2) return xml(props('/', '<d:current-user-principal><d:href>/101/principal/</d:href></d:current-user-principal>'));
    if (calls.length === 3) return xml(props('/101/principal/', `<c:calendar-home-set><d:href>${home}</d:href></c:calendar-home-set>`));
    const rights = (value) => `<d:current-user-privilege-set><d:privilege><d:${value}/></d:privilege></d:current-user-privilege-set>`;
    return xml(
      props(home, '<d:resourcetype><d:collection/></d:resourcetype>'),
      props(home + 'readonly/', `<d:resourcetype><c:calendar/></d:resourcetype>${rights('read')}`),
      props(home + 'study/', `<d:displayname>Дела &amp; встречи</d:displayname><d:resourcetype><c:calendar/></d:resourcetype>${rights('write')}`),
    );
  });
  assert.deepEqual(calendars, [{ label: 'Дела & встречи', url: collection }]);
  assert.ok(calls.every(([, method]) => method === 'PROPFIND'));
  let redirects = 0;
  await assert.rejects(discoverIcloudCalendars('test', 'secret', async () => {
    redirects += 1;
    return new Response(null, { status: 301, headers: { Location: 'https://caldav.icloud.com.invalid.test/' } });
  }), /iCloud CalDAV address/);
  assert.equal(redirects, 1);
});

test('iCloud возвращает расписание с переносами, датами на весь день и занятостью', async () => {
  const allDay = ics('BEGIN:VEVENT', 'UID:holiday', 'DTSTART;VALUE=DATE:20261218', 'DTEND;VALUE=DATE:20261219',
    'TRANSP:TRANSPARENT', 'SUMMARY:День подготовки', 'END:VEVENT');
  const provider = icloudCalendar(config, async (url, request) => {
    assert.equal(url, collection);
    assert.equal(request.method, 'REPORT');
    assert.match(request.body, /<c:expand start="20261217T210000Z" end="20261220T210000Z"/);
    return xml(resource(single), props(home + 'study/other.ics', `<c:calendar-data><![CDATA[${allDay}]]></c:calendar-data>`));
  });
  const page = await provider.list(agendaRange('week', dates, undefined, timeZone), 10);
  assert.equal(page.limited, false);
  assert.equal(page.events[0].date, date);
  assert.equal(page.events[0].free, true);
  assert.equal(page.events[1].start, '2026-12-18T13:00:00.000Z');
  assert.equal(page.events[1].version, '"v1"');
  assert.equal(page.events[1].free, false);
});

test('iCloud записывает уведомление и ежедневную серию под устойчивым UID', async () => {
  const saved = new Map();
  const provider = icloudCalendar(config, async (url, request) => {
    if (request.method === 'GET') return new Response(saved.get(url));
    assert.equal(request.method, 'PUT');
    assert.equal(request.headers['If-None-Match'], '*');
    if (saved.has(url)) return new Response(null, { status: 412 });
    saved.set(url, request.body);
    return new Response(null, { status: 201 });
  });
  const [action] = scheduleActions([{ ...event, kind: 'reminder', title: 'Утреннее напоминание', time: '08:00', repeatDays: 30 }],
    provider, timeZone);
  await provider.save('cloud:test:1', action);
  await provider.save('cloud:test:1', action);
  assert.equal(saved.size, 1);
  const entry = new ICAL.Component(ICAL.parse([...saved.values()][0])).getFirstSubcomponent('vevent');
  assert.equal(entry.getFirstPropertyValue('dtstart').toString(), '2026-12-18T05:00:00Z');
  assert.equal(entry.getFirstPropertyValue('rrule').count, 30);
  assert.equal(entry.getFirstSubcomponent('valarm').getFirstPropertyValue('trigger').toSeconds(), 0);
});

test('серия iCloud сохраняет местный час после перехода на летнее время', async () => {
  let written;
  const provider = icloudCalendar(config, async (_url, request) => {
    written = request.body;
    return new Response(null, { status: 201 });
  });
  const [action] = scheduleActions([{ ...event, kind: 'reminder', due: '2026-03-28', time: '08:00', repeatDays: 3 }],
    provider, 'Europe/Berlin');
  await provider.save('summer:1', action);
  const entry = new ICAL.Component(ICAL.parse(written)).getFirstSubcomponent('vevent');
  assert.equal(entry.getFirstPropertyValue('dtstart').toString(), '2026-03-28T07:00:00Z');
  assert.deepEqual(entry.getFirstProperty('rdate').getValues().map((time) => time.toString()),
    ['2026-03-29T06:00:00Z', '2026-03-30T06:00:00Z']);
});

test('перенос события iCloud использует ETag, сохраняет поля iPhone и выдерживает повтор', async () => {
  let data = single;
  let version = '"v1"';
  let writes = 0;
  const provider = icloudCalendar(config, async (url, request) => {
    if (request.method === 'REPORT') return xml(resource(data, version));
    assert.equal(url, eventPath);
    if (request.method === 'GET') return new Response(data, { headers: { ETag: version } });
    assert.equal(request.headers['If-Match'], version);
    assert.equal(request.headers['If-None-Match'], undefined);
    writes += 1;
    data = request.body;
    version = '"v2"';
    return new Response(null, { status: 204 });
  });
  const draft = await prepareMove({ title: 'Репетиция', date, action: { ...event, due: '2026-12-19', time: '17:00' } },
    provider, dates.today, timeZone);
  version = '"changed-on-iphone"';
  await assert.rejects(provider.move(draft), /changed after confirmation/);
  assert.equal(writes, 0);
  version = '"v1"';
  await provider.move(draft);
  await provider.move(draft);
  assert.equal(writes, 1);
  assert.match(data, /LOCATION:Кабинет 12/);
  assert.match(data, /UID:review/);
  assert.match(data, /DTSTART:20261219T140000Z/);
  assert.match(data, /DTEND:20261219T150000Z/);
});

test('перенос одного повтора iCloud не переписывает исходную серию', async () => {
  const master = ics('BEGIN:VEVENT', 'UID:review', 'DTSTART;TZID=Europe/Moscow:20261217T160000',
    'DTEND;TZID=Europe/Moscow:20261217T163000', 'RRULE:FREQ=DAILY;COUNT=4', 'SUMMARY:Репетиция', 'END:VEVENT');
  const expanded = ics('BEGIN:VEVENT', 'UID:review', 'DTSTART:20261218T130000Z', 'DTEND:20261218T133000Z',
    'RECURRENCE-ID:20261218T130000Z', 'SUMMARY:Репетиция', 'END:VEVENT');
  let output;
  const provider = icloudCalendar(config, async (url, request) => {
    if (request.method === 'REPORT') return xml(resource(expanded));
    if (request.method === 'GET') return new Response(master, { headers: { ETag: '"v1"' } });
    assert.equal(url, eventPath);
    output = request.body;
    return new Response(null, { status: 204 });
  });
  const draft = await prepareMove({ title: 'Репетиция', date, action: { ...event, time: '17:00' } }, provider, date, timeZone);
  await provider.move(draft);
  const [original, changed] = new ICAL.Component(ICAL.parse(output)).getAllSubcomponents('vevent');
  assert.equal(original.getFirstPropertyValue('rrule').count, 4);
  assert.equal(changed.hasProperty('rrule'), false);
  assert.match(output, /RECURRENCE-ID;TZID=Europe\/Moscow:20261218T160000/);
  assert.match(output, /DTSTART;TZID=Europe\/Moscow:20261218T170000/);
});
