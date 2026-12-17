import ICAL from 'ical.js';
import { appleUrl, caldavClient, namespaces } from './icloud-caldav.mjs';
import { calendarInstant, nextDate } from './planning.mjs';

const { DAV, CAL } = namespaces;
const RECURRENCE = ['rrule', 'rdate', 'exdate', 'exrule'];

function calendarDocument(value) {
  const document = new ICAL.Component(ICAL.parse(value));
  if (document.name !== 'vcalendar') throw new Error('Invalid iCloud iCalendar document');
  return document;
}

function stamp(instant) {
  return new Date(instant).toISOString().replace(/[-:]|\.\d{3}/g, '');
}

function timeFor(value, allDay) {
  return allDay ? ICAL.Time.fromDateString(value) : ICAL.Time.fromJSDate(new Date(value), true);
}

function startAndEnd(calendar) {
  const allDay = !calendar.start;
  return [
    timeFor(calendar.start ?? calendar.date, allDay),
    timeFor(calendar.end ?? calendar.endDate, allDay),
  ];
}

function serialize(document) {
  return document.toString() + '\r\n';
}

function timeZone(component, id) {
  const match = component.getAllSubcomponents('vtimezone').find((node) => node.getFirstPropertyValue('tzid') === id);
  return match && new ICAL.Timezone({ component: match });
}

function displayTime(value, prop, document, zone) {
  if (value.isDate) return value.toString();
  if (value.zone === ICAL.Timezone.utcTimezone) return value.toJSDate().toISOString();
  const id = prop?.getParameter('tzid');
  const defined = id && timeZone(document, id);
  if (defined) {
    const time = value.clone();
    time.zone = defined;
    return time.toJSDate().toISOString();
  }
  const [day, time] = value.toString().split('T');
  return new Date(calendarInstant(day, time.slice(0, 5), id || zone) + value.second * 1000).toISOString();
}

function titleOf(event) {
  return Array.from(String(event.getFirstPropertyValue('summary') || 'Без названия')
    .replace(/[\r\n\t]/g, ' ')).slice(0, 100).join('').trim() || 'Без названия';
}

function eventUrl(calendar, href, base) {
  const url = appleUrl(href, base);
  const leaf = url.pathname.slice(calendar.pathname.length);
  if (!url.pathname.startsWith(calendar.pathname) || !/^[^/]+\.ics$/i.test(leaf)
    || /%(?:2f|5c|25|2e)/i.test(leaf) || url.origin !== calendar.origin) {
    throw new Error('iCloud event is outside the selected calendar');
  }
  return url;
}

function matchesRange(date, endDate, start, end, range) {
  if (date && range.first && range.last) return date <= range.last && endDate > range.first;
  if (date) {
    start = new Date(calendarInstant(date, '00:00', range.timeZone)).toISOString();
    end = new Date(calendarInstant(endDate, '00:00', range.timeZone)).toISOString();
  }
  return start < range.until && (end > range.from || end === start && start >= range.from);
}

function alarms(event) {
  const alarm = new ICAL.Component('valarm');
  alarm.addPropertyWithValue('action', 'DISPLAY');
  alarm.addPropertyWithValue('description', 'Напоминание');
  alarm.addPropertyWithValue('trigger', ICAL.Duration.fromSeconds(0));
  event.addSubcomponent(alarm);
}

function calendarEntry(uid, action) {
  const document = new ICAL.Component('vcalendar');
  document.addPropertyWithValue('version', '2.0');
  document.addPropertyWithValue('prodid', '-//Study Assistant//iCloud Calendar//EN');
  const event = new ICAL.Component('vevent');
  const [start, end] = startAndEnd(action.calendar);
  event.addPropertyWithValue('uid', uid);
  event.addPropertyWithValue('dtstamp', timeFor(new Date().toISOString()));
  event.addPropertyWithValue('summary', action.title);
  event.addPropertyWithValue('dtstart', start);
  event.addPropertyWithValue('dtend', end);
  if (action.kind === 'reminder') {
    event.addPropertyWithValue('transp', 'TRANSPARENT');
    alarms(event);
    if (action.repeatDays > 1) {
      const { date, timeZone } = action.calendar;
      const following = Array.from({ length: action.repeatDays - 1 }, (_, index) => {
        const day = nextDate(date, index + 1);
        return calendarInstant(day, action.time, timeZone);
      });
      const utcDay = 86_400_000;
      if (following.every((value, index) => value === Date.parse(action.calendar.start) + utcDay * (index + 1))) {
        event.addPropertyWithValue('rrule', ICAL.Recur.fromString(`FREQ=DAILY;COUNT=${action.repeatDays}`));
      } else {
        const dates = new ICAL.Property('rdate');
        dates.setValues(following.map((value) => ICAL.Time.fromJSDate(new Date(value), true)));
        event.addProperty(dates);
      }
    }
  }
  document.addSubcomponent(event);
  return document;
}

function recurrenceKey(event, document, zone) {
  const prop = event.getFirstProperty('recurrence-id');
  return prop && displayTime(prop.getFirstValue(), prop, document, zone);
}

function setInZone(value, original, document, zone, absolute) {
  if (value.isDate || !original) return value;
  const originalValue = original.getFirstValue();
  if (originalValue?.isDate || originalValue?.zone === ICAL.Timezone.utcTimezone) return value;
  const id = original.getParameter('tzid');
  const defined = id && timeZone(document, id);
  if (defined) return value.convertToZone(defined);
  const formatter = new Intl.DateTimeFormat('en-GB', {
    timeZone: id || zone, year: 'numeric', month: '2-digit', day: '2-digit',
    hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23',
  });
  const values = Object.fromEntries(formatter.formatToParts(Date.parse(absolute)).map(({ type, value: part }) => [type, part]));
  return ICAL.Time.fromDateTimeString(`${values.year}-${values.month}-${values.day}T${values.hour}:${values.minute}:${values.second}`);
}

function occurrence(event, prefix, value, original, document, zone, absolute) {
  event.removeAllProperties(prefix);
  const property = event.addPropertyWithValue(prefix, setInZone(value, original, document, zone, absolute));
  const id = original?.getParameter('tzid');
  if (id && !value.isDate && !original.getFirstValue().isDate) property.setParameter('tzid', id);
  return property;
}

function timeBounds(event, document, zone) {
  const view = new ICAL.Event(event);
  const start = displayTime(view.startDate, event.getFirstProperty('dtstart'), document, zone);
  const end = displayTime(view.endDate, event.getFirstProperty('dtend') ?? event.getFirstProperty('dtstart'), document, zone);
  return { start, end, allDay: view.startDate.isDate };
}

function moveEvent(document, action, version) {
  const { source, calendar } = action;
  const zone = calendar.timeZone;
  const series = document.getAllSubcomponents('vevent')
    .filter((event) => event.getFirstPropertyValue('uid') === source.uid);
  const master = series.find((event) => !event.hasProperty('recurrence-id'));
  const repeated = master && (series.length > 1 || RECURRENCE.some((name) => master.hasProperty(name)));
  const recurrence = source.recurrence || (repeated ? source.date ?? source.start : null);
  let event = recurrence ? series.find((entry) => recurrenceKey(entry, document, zone) === recurrence) : master;
  const [start, end] = startAndEnd(calendar);
  if (event) {
    const previous = timeBounds(event, document, zone);
    if (previous.start === (calendar.start ?? calendar.date) && previous.end === (calendar.end ?? calendar.endDate)) return false;
  }
  if (!version || version !== source.version) throw new Error('iCloud event changed after confirmation preview');
  if (recurrence && !event && master) {
    event = new ICAL.Component(JSON.parse(JSON.stringify(master.toJSON())));
    for (const property of RECURRENCE) event.removeAllProperties(property);
    const original = master.getFirstProperty('dtstart');
    const repeat = timeFor(recurrence, original.getFirstValue().isDate);
    occurrence(event, 'recurrence-id', repeat, original, document, zone, recurrence);
    document.addSubcomponent(event);
  }
  if (!event) throw new Error('iCloud event no longer exists');
  if (repeated && Boolean(source.date) !== start.isDate) throw new Error('Cannot change the time type of a single repeat');
  const original = event.getFirstProperty('dtstart');
  occurrence(event, 'dtstart', start, original, document, zone, calendar.start);
  occurrence(event, 'dtend', end, original, document, zone, calendar.end);
  event.removeAllProperties('duration');
  event.updatePropertyWithValue('dtstamp', timeFor(new Date().toISOString()));
  event.updatePropertyWithValue('sequence', (Number(event.getFirstPropertyValue('sequence')) || 0) + 1);
  return true;
}

export function icloudCalendar(env, fetcher = fetch) {
  const { ICLOUD_USERNAME, ICLOUD_APP_PASSWORD, ICLOUD_CALENDAR_URL } = env;
  if (!ICLOUD_USERNAME || !ICLOUD_APP_PASSWORD || !ICLOUD_CALENDAR_URL) return null;
  const calendar = appleUrl(ICLOUD_CALENDAR_URL);
  if (!calendar.pathname.endsWith('/') || calendar.pathname === '/') throw new Error('Select a specific iCloud calendar URL');
  const client = caldavClient(ICLOUD_USERNAME, ICLOUD_APP_PASSWORD, fetcher);

  return {
    label: 'Календарь iCloud',
    savedLabel: 'Сохранено в календаре iCloud',
    target: `icloud:${calendar.href}`,
    async list(range, limit) {
      const entries = await client.report(calendar, stamp(range.from), stamp(range.until));
      const events = [];
      let limited = false;
      for (const entry of entries) {
        const data = entry.get(CAL, 'calendar-data')?.text;
        const version = entry.get(DAV, 'getetag')?.text.trim();
        if (!data || !entry.href) {
          limited = true;
          continue;
        }
        const resource = eventUrl(calendar, entry.href, entry.base).href;
        const document = calendarDocument(data);
        for (const event of document.getAllSubcomponents('vevent')) {
          if (RECURRENCE.some((name) => event.hasProperty(name))) {
            // A server that ignored the expansion must not produce a partial view of this series.
            limited = true;
            continue;
          }
          if (event.getFirstPropertyValue('status') === 'CANCELLED' || !event.hasProperty('dtstart')) continue;
          const { start, end, allDay } = timeBounds(event, document, range.timeZone);
          const bounds = allDay ? { date: start, endDate: end } : { start, end };
          if (!matchesRange(bounds.date, bounds.endDate, bounds.start, bounds.end, range)) continue;
          const uid = event.getFirstPropertyValue('uid');
          if (!uid) {
            limited = true;
            continue;
          }
          const recurrence = recurrenceKey(event, document, range.timeZone);
          events.push({
            id: `${resource}#${recurrence ?? start}`, resource, uid, recurrence, version, ...bounds,
            free: event.getFirstPropertyValue('transp') === 'TRANSPARENT',
            title: titleOf(event),
          });
        }
      }
      events.sort((a, b) => (a.start ?? a.date).localeCompare(b.start ?? b.date) || a.title.localeCompare(b.title, 'ru'));
      return { events: events.slice(0, limit), limited: limited || events.length > limit };
    },
    async save(key, action) {
      const hash = await crypto.subtle.digest('SHA-256', new TextEncoder().encode('study-assistant:' + key));
      const id = Array.from(new Uint8Array(hash), (byte) => byte.toString(16).padStart(2, '0')).join('');
      const uid = id + '@study-assistant';
      const address = eventUrl(calendar, id + '.ics', calendar);
      const status = await client.write(address, serialize(calendarEntry(uid, action)));
      if (status >= 200 && status < 300) return;
      if (status === 412 || status === 409) {
        const { data } = await client.read(address);
        const event = calendarDocument(data).getFirstSubcomponent('vevent');
        if (event?.getFirstPropertyValue('uid') === uid && event.getFirstPropertyValue('status') !== 'CANCELLED') return;
      }
      throw new Error(`iCloud event write: HTTP ${status}`);
    },
    async move(action) {
      if (!action.source.version) throw new Error('iCloud event version is unavailable');
      const address = eventUrl(calendar, action.source.resource, calendar);
      const { data, version } = await client.read(address);
      const document = calendarDocument(data);
      if (!moveEvent(document, action, version)) return;
      const status = await client.write(address, serialize(document), version);
      if (status < 200 || status >= 300) throw new Error(`iCloud event move: HTTP ${status}`);
    },
  };
}
