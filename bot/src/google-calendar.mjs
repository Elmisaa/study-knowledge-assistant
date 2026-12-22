import { textLimit } from './assistant.mjs';

export const GOOGLE_SCOPE = 'https://www.googleapis.com/auth/calendar.events.owned';
export const TOKEN_URL = 'https://oauth2.googleapis.com/token';

function eventTime({ date, endDate, start, end, timeZone }) {
  return {
    start: start ? { dateTime: start, timeZone } : { date },
    end: end ? { dateTime: end, timeZone } : { date: endDate },
  };
}

function sameTime(event, schedule) {
  return schedule.start
    ? Date.parse(event.start?.dateTime) === Date.parse(schedule.start) && Date.parse(event.end?.dateTime) === Date.parse(schedule.end)
    : event.start?.date === schedule.date && event.end?.date === schedule.endDate;
}

export function googleCalendar(env, request = fetch) {
  const { GOOGLE_CALENDAR_ID: id, GOOGLE_CLIENT_ID, GOOGLE_CLIENT_SECRET, GOOGLE_REFRESH_TOKEN } = env;
  if (!id || !GOOGLE_CLIENT_ID || !GOOGLE_CLIENT_SECRET || !GOOGLE_REFRESH_TOKEN) return null;
  const url = `https://www.googleapis.com/calendar/v3/calendars/${encodeURIComponent(id)}/events`;
  let authorization;

  async function token() {
    const response = await request(TOKEN_URL, {
      method: 'POST', redirect: 'manual', signal: AbortSignal.timeout(6000),
      body: new URLSearchParams({
        client_id: GOOGLE_CLIENT_ID,
        client_secret: GOOGLE_CLIENT_SECRET,
        refresh_token: GOOGLE_REFRESH_TOKEN,
        grant_type: 'refresh_token',
      }),
    });
    if (!response.ok) throw new Error(`Google OAuth: ${response.status}`);
    const { access_token } = await response.json();
    if (typeof access_token !== 'string' || !access_token) throw new Error('Google OAuth: missing access token');
    return access_token;
  }

  async function call(path, init = {}) {
    authorization ??= token();
    const access = await authorization;
    return request(path, {
      ...init, redirect: 'manual', signal: AbortSignal.timeout(6000),
      headers: { Authorization: `Bearer ${access}`, 'Content-Type': 'application/json', ...init.headers },
    });
  }

  return {
    label: 'Google Calendar',
    target: `google:${id}`,
    async save(key, action) {
      const bytes = await crypto.subtle.digest('SHA-256', new TextEncoder().encode('obsidian-assistant:' + key));
      const marker = Array.from(new Uint8Array(bytes), (byte) => byte.toString(16).padStart(2, '0')).join('');
      const eventId = 'as' + marker;
      const response = await call(url, {
        method: 'POST',
        body: JSON.stringify({
          id: eventId, summary: action.title,
          ...eventTime(action.calendar),
          ...(action.kind === 'reminder' ? {
            transparency: 'transparent',
            reminders: { useDefault: false, overrides: [{ method: 'popup', minutes: 0 }] },
            ...(action.repeatDays > 1 ? { recurrence: [`RRULE:FREQ=DAILY;COUNT=${action.repeatDays}`] } : {}),
          } : {}),
          extendedProperties: { private: { assistantKey: marker } },
        }),
      });
      if (response.ok) return;
      if (response.status === 409) {
        const existing = await call(url + '/' + eventId);
        if (existing.ok) {
          const event = await existing.json();
          if (event.status !== 'cancelled' && event.extendedProperties?.private?.assistantKey === marker) return;
        }
      }
      throw new Error(`Google Calendar: ${response.status}`);
    },
    async move(action) {
      const path = url + '/' + encodeURIComponent(action.source.id);
      const response = await call(path, {
        method: 'PATCH', body: JSON.stringify(eventTime(action.calendar)),
        headers: { 'If-Match': action.source.version },
      });
      if (response.ok) return;
      if (response.status === 412) {
        const current = await call(path);
        if (current.ok && sameTime(await current.json(), action.calendar)) return;
      }
      throw new Error(`Google Calendar: ${response.status}`);
    },
    async list(range, limit) {
      const query = new URLSearchParams({
        timeMin: range.from, timeMax: range.until, timeZone: range.timeZone,
        orderBy: 'startTime', singleEvents: 'true', maxResults: String(limit),
        fields: 'items(id,etag,summary,start(date,dateTime),end(date,dateTime),transparency),nextPageToken',
      });
      const events = [];
      let next;
      // Google may return short pages. Cap traversal so agenda requests have bounded latency.
      for (let page = 0; page < 3 && events.length < limit; page += 1) {
        if (next) query.set('pageToken', next);
        const response = await call(url + '?' + query);
        if (!response.ok) throw new Error(`Google Calendar: ${response.status}`);
        const result = await response.json();
        for (const item of result.items ?? []) {
          if (item.start?.date || Number.isFinite(Date.parse(item.start?.dateTime))) {
            events.push({
              id: item.id,
              version: item.etag,
              title: textLimit(item.summary, 100).replace(/[\r\n\t]+/g, ' ').trim() || 'Без названия',
              date: item.start.date,
              endDate: item.end?.date,
              start: item.start.dateTime,
              end: item.end?.dateTime,
              free: item.transparency === 'transparent',
            });
          }
        }
        next = result.nextPageToken;
        if (!next) break;
      }
      return { events: events.slice(0, limit), limited: Boolean(next) || events.length > limit };
    },
  };
}
