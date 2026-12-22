import { UserError } from './media.mjs';

const DAY = 86_400_000;
const MAX_EVENTS = 20;

export function validDate(value) {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value) || value.startsWith('0000')) return false;
  const date = new Date(value + 'T00:00:00Z');
  return Number.isFinite(date.valueOf()) && date.toISOString().slice(0, 10) === value;
}

export function nextDate(date, days = 1) {
  return new Date(Date.parse(date + 'T00:00:00Z') + days * DAY).toISOString().slice(0, 10);
}

function wallTime(instant, timeZone) {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone, year: 'numeric', month: '2-digit', day: '2-digit',
    hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23',
  }).formatToParts(instant);
  const read = (type) => parts.find((part) => part.type === type).value;
  return `${read('year')}-${read('month')}-${read('day')}T${read('hour')}:${read('minute')}:${read('second')}`;
}

export function calendarInstant(date, time, timeZone) {
  const wall = `${date}T${time}:00`;
  const utc = Date.parse(wall + 'Z');
  const offsets = new Set([-DAY, 0, DAY].map((delta) =>
    Date.parse(wallTime(utc + delta, timeZone) + 'Z') - (utc + delta)));
  const matches = [...offsets].map((offset) => utc - offset)
    .filter((instant) => wallTime(instant, timeZone) === wall);
  if (matches.length !== 1) {
    throw new UserError('Это местное время неоднозначно или пропущено при переводе часов. Укажи другое время.');
  }
  return matches[0];
}

export function scheduleActions(actions, provider, timeZone) {
  return actions.map((action) => {
    if (!['event', 'reminder'].includes(action.kind)) return action;
    if (!provider) throw new UserError('Подключи календарь, чтобы добавить событие или напоминание. Задачи доступны по /tasks.');
    if (!action.time) {
      return { ...action, calendar: { target: provider.target, date: action.due, endDate: nextDate(action.due), timeZone } };
    }
    const start = calendarInstant(action.due, action.time, timeZone);
    const end = start + (action.durationMinutes ?? (action.kind === 'reminder' ? 5 : 30)) * 60_000;
    if (action.repeatDays > 1) {
      for (let day = 1; day < action.repeatDays; day += 1) {
        calendarInstant(nextDate(action.due, day), action.time, timeZone);
      }
    }
    return {
      ...action, calendar: {
        target: provider.target, date: action.due, timeZone,
        start: new Date(start).toISOString(), end: new Date(end).toISOString(),
      },
    };
  });
}

export function agendaRange(period, dates, date, timeZone) {
  const first = period === 'date' ? date : period === 'tomorrow' ? nextDate(dates.today) : dates.today;
  const last = period === 'week' ? dates.endOfWeek : first;
  return calendarRange(first, last, timeZone);
}

function calendarRange(first, last, timeZone) {
  return {
    first, last, timeZone,
    from: new Date(calendarInstant(first, '00:00', timeZone)).toISOString(),
    until: new Date(calendarInstant(nextDate(last), '00:00', timeZone)).toISOString(),
  };
}

export function planningCommand(text) {
  const match = /^\/(tasks|calendar)(?:@\w+)?(?:\s+(\S+))?\s*$/i.exec(text ?? '');
  if (!match) return null;
  const [, command, argument] = match.map((value) => value?.toLowerCase());
  const choices = command === 'tasks' ? ['today', 'tomorrow', 'week', 'overdue', 'all'] : ['today', 'tomorrow', 'week'];
  if (!argument || choices.includes(argument)) {
    return { command, period: argument ?? (command === 'tasks' ? 'all' : 'today') };
  }
  if (validDate(argument)) return { command, period: 'date', date: argument };
  throw new UserError(`Выбери период: /${command} ${choices.join(' | ')} или дата в формате ГГГГ-ММ-ДД.`);
}

export function calendarDraft(actions, provider) {
  const events = actions.filter((action) => action.calendar);
  return events.length ? '\n\n' + (provider?.label ?? 'Календарь') + '\n' + events.map((action) => {
    const start = action.time ? `${action.time}, ${action.durationMinutes ?? (action.kind === 'reminder' ? 5 : 30)} мин` : 'весь день';
    const recurrence = action.repeatDays > 1 ? `, ежедневно, ${action.repeatDays} дн.` : '';
    const operation = action.source ? 'Перенос · ' : action.kind === 'reminder' ? 'Напоминание · ' : '';
    return `— ${operation}${action.title} (${action.due}, ${start}${recurrence})`;
  }).join('\n') : '';
}

export async function prepareMove(intent, provider, today, timeZone) {
  if (!provider) throw new UserError('Подключи календарь, чтобы перенести событие.');
  const first = intent.date ?? today;
  const last = intent.date ?? nextDate(today, 30);
  let page;
  try {
    page = await provider.list(calendarRange(first, last, timeZone), 100);
  } catch {
    throw new UserError('Календарь недоступен. Проверь подключение и повтори перенос.');
  }
  if (page.limited) throw new UserError('Найдено слишком много событий. Укажи исходный день.');
  const fold = (value) => value.toLowerCase().replaceAll('ё', 'е').trim();
  const equal = page.events.filter((event) => fold(event.title) === fold(intent.title));
  const terms = (value) => (fold(value).match(/[\p{L}\p{N}]+/gu) ?? []).filter((word) => word.length > 2);
  const search = terms(intent.title);
  const matches = equal.length ? equal : page.events.filter((event) => {
    const words = terms(event.title);
    return search.length > 0 && search.every((term) => words.some((word) =>
      word === term || (word.length >= 4 && term.length >= 4 && word.slice(0, 4) === term.slice(0, 4))));
  });
  if (!matches.length) throw new UserError('Не нашёл это событие. Укажи его название и исходную дату.');
  if (matches.length !== 1) {
    const candidates = matches.slice(0, 4).map((event) => `— ${event.date ?? wallTime(Date.parse(event.start), timeZone).slice(0, 16).replace('T', ' ')} ${event.title}`);
    throw new UserError('Найдено несколько событий. Уточни исходную дату или точное название.\n' + candidates.join('\n'));
  }
  const [source] = matches;
  const { action } = intent;
  const minutes = source.start ? Math.round((Date.parse(source.end) - Date.parse(source.start)) / 60_000) : 30;
  const time = action.time ?? (source.start && wallTime(Date.parse(source.start), timeZone).slice(11, 16));
  const [moved] = scheduleActions([{
    ...action, title: source.title, time,
    source, durationMinutes: action.durationMinutes ?? Math.max(1, minutes),
  }], provider, timeZone);
  if (source.date && !time) {
    const days = (Date.parse(source.endDate) - Date.parse(source.date)) / DAY;
    moved.calendar.endDate = nextDate(moved.due, Math.max(1, days));
  }
  return moved;
}

export async function calendarConflicts(actions, provider) {
  const warnings = new Set();
  const appointments = actions.filter((record) => record.kind === 'event' && record.calendar).map((action) => {
    const { date, endDate, start, end, timeZone } = action.calendar;
    const range = start ? { from: start, until: end, timeZone }
      : calendarRange(date, nextDate(endDate, -1), timeZone);
    return { action, range };
  });
  for (const [index, { action, range }] of appointments.entries()) {
    for (const other of appointments.slice(index + 1)) {
      if (range.from < other.range.until && other.range.from < range.until) {
        warnings.add(`${action.title}: ${other.action.title}`);
      }
    }
    try {
      const { events, limited } = await provider.list(range, 100);
      for (const event of events) {
        if (!event.free && (!action.source || event.id !== action.source.id)) warnings.add(`${action.title}: ${event.title}`);
      }
      if (limited) warnings.add('Часть событий календаря недоступна для проверки.');
    } catch {
      warnings.add('Проверить пересечения не удалось. Календарь недоступен.');
    }
  }
  return warnings.size ? '\n\nПересечения и предупреждения\n'
    + [...warnings].slice(0, 6).map((warning) => '— ' + warning).join('\n') : '';
}

export async function publishEvents(batch, actions, provider) {
  const saved = [];
  const pending = [];
  for (const [index, action] of actions.entries()) {
    if (!action.calendar) continue;
    try {
      if (action.calendar.target !== provider?.target) throw new Error('Calendar target has changed');
      const key = `${batch}:${index + 1}`;
      if (action.source) await provider.move(action, key);
      else await provider.save(key, action);
      saved.push(action.title);
    } catch {
      pending.push(action.title);
    }
  }
  return { saved, pending };
}

export function calendarReceipt({ saved, pending }, label) {
  const rows = [];
  if (saved.length) rows.push(`${label}\n` + saved.map((title) => '— ' + title).join('\n'));
  if (pending.length) rows.push('Не удалось подтвердить запись в календаре\n' + pending.map((title) => '— ' + title).join('\n'));
  return rows.length ? '\n\n' + rows.join('\n\n') : '';
}

export async function formatAgenda(provider, range) {
  if (!provider) return 'Календарь не подключён. Задачи Obsidian доступны по /tasks.';
  let page;
  try {
    page = await provider.list(range, MAX_EVENTS + 1);
  } catch (error) {
    const status = /^(?:Google OAuth|Google Calendar): \d{3}$/.test(error?.message) ? error.message : error?.name;
    console.warn('Calendar read failed', provider.label, status);
    return `${provider.label} недоступен. Проверь подключение и разрешение на чтение.`;
  }
  const rangeLabel = range.first === range.last ? range.first : `${range.first} — ${range.last}`;
  const rows = page.events.slice(0, MAX_EVENTS).map((event) => {
    const isAllDay = typeof event.date === 'string';
    const when = isAllDay ? event.date : wallTime(Date.parse(event.start), range.timeZone).slice(0, 16).replace('T', ' ');
    return `— ${when}${isAllDay ? ' (весь день)' : ''} · ${event.title}`;
  });
  const suffix = page.limited || page.events.length > MAX_EVENTS ? '\nПоказана часть событий.' : '';
  return `${provider.label} · ${rangeLabel}\n${rows.join('\n') || 'Событий нет.'}${suffix}`;
}
