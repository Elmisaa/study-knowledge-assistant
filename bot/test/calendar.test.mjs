import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { localVault } from '../local/vault.mjs';
import { macCalendar } from '../local/mac-calendar.mjs';
import { interpret } from '../src/assistant.mjs';
import { googleCalendar } from '../src/google-calendar.mjs';
import { markdownRecords, openTasks } from '../src/knowledge.mjs';
import {
  agendaRange, calendarConflicts, formatAgenda, planningCommand, prepareMove, publishEvents, scheduleActions,
} from '../src/planning.mjs';

const timeZone = 'Europe/Moscow';
const date = '2026-12-18';
const calendars = {
  GOOGLE_CALENDAR_ID: 'personal+id@group.calendar.google.com', GOOGLE_CLIENT_ID: 'test-id',
  GOOGLE_CLIENT_SECRET: 'test-secret', GOOGLE_REFRESH_TOKEN: 'test-refresh',
};
const appointment = (extra = {}) => ({ kind: 'event', title: 'Приём у врача', due: date, time: '16:00', ...extra });
const dates = { today: date, endOfWeek: '2026-12-20' };

test('задача с часом остаётся в Markdown, событие использует часовой пояс и время без часа означает весь день', () => {
  const provider = { target: 'mac:test' };
  const [task, event, allDay] = scheduleActions([
    appointment({ kind: 'task' }), appointment(), appointment({ time: undefined }),
  ], provider, timeZone);
  assert.equal(task.calendar, undefined);
  assert.equal(event.calendar.start, '2026-12-18T13:00:00.000Z');
  assert.equal(event.calendar.end, '2026-12-18T13:30:00.000Z');
  assert.equal(allDay.calendar.endDate, '2026-12-19');
  assert.throws(() => scheduleActions([appointment()], null, timeZone), /Подключи календарь/);
  assert.throws(() => scheduleActions([appointment({ due: '2026-03-29', time: '02:30' })], provider, 'Europe/Berlin'), /пропущено/);
});

test('список дел учитывает день, просрочку и старый формат файлов', () => {
  const dated = markdownRecords('demo', [appointment({ kind: 'task' })]).map(({ content }) => ({ text: content }));
  dated.push({ text: '- [ ] Проверить конспект 📅 2026-12-17\n- [x] Готово 📅 2026-12-17\n- [ ] Купить книгу' });
  assert.equal(openTasks(dated, 'today', dates)[0].time, '16:00');
  assert.deepEqual(openTasks(dated, 'overdue', dates).map(({ title }) => title), ['Проверить конспект']);
  assert.equal(openTasks(dated, 'all', dates).length, 3);
  assert.deepEqual(planningCommand('/calendar 2026-12-18'), { command: 'calendar', period: 'date', date });
});

test('два напоминания после уточнения передают в календарь только согласованные часы и число дней', async () => {
  const prior = 'Напоминай утром и вечером 30 дней';
  const env = {
    TIME_ZONE: timeZone,
    AI: { async run(_id, input) {
      assert.equal(JSON.parse(input.messages[1].content).previousRequest, prior);
      return { response: { mode: 'actions', actions: [
        appointment({ kind: 'reminder', time: '08:00', repeatDays: 30 }),
        appointment({ kind: 'reminder', time: '20:00', repeatDays: 30 }),
      ] } };
    } },
  };
  const result = await interpret(env, 'В 8:00 и в 20:00', date, prior);
  const seen = [];
  const provider = { target: 'mac:local', save: async (key, action) => { seen.push([key, action.time, action.repeatDays]); } };
  const actions = scheduleActions(result.actions, provider, timeZone);
  assert.deepEqual((await publishEvents('id', actions, provider)).pending, []);
  assert.deepEqual(seen, [['id:1', '08:00', 30], ['id:2', '20:00', 30]]);
});

test('Google Calendar использует OAuth, предупреждает о повторе через идентификатор и ставит ежедневное уведомление', async () => {
  const created = new Map();
  let authorizations = 0;
  const provider = googleCalendar(calendars, async (url, options) => {
    if (new URL(url).hostname === 'oauth2.googleapis.com') {
      assert.equal(options.body.get('grant_type'), 'refresh_token');
      authorizations += 1;
      return Response.json({ access_token: 'access' });
    }
    assert.equal(options.headers.Authorization, 'Bearer access');
    assert.match(url, /personal%2Bid%40group.calendar.google.com/);
    if (options.method === 'POST') {
      const event = JSON.parse(options.body);
      assert.equal(event.description, undefined);
      assert.deepEqual(event.recurrence, ['RRULE:FREQ=DAILY;COUNT=30']);
      assert.deepEqual(event.reminders.overrides, [{ method: 'popup', minutes: 0 }]);
      if (created.has(event.id)) return new Response(null, { status: 409 });
      created.set(event.id, event);
      return Response.json({});
    }
    return Response.json(created.get(url.split('/').at(-1)));
  });
  const [entry] = scheduleActions([appointment({ kind: 'reminder', body: 'личные заметки', repeatDays: 30 })], provider, timeZone);
  await provider.save('batch:1', entry);
  await provider.save('batch:1', entry);
  assert.equal(authorizations, 1);
  assert.equal(created.size, 1);
});

test('Google Calendar запрашивает расписание за выбранный период и переносит по версии события', async () => {
  let patched;
  const provider = googleCalendar(calendars, async (url, options) => {
    if (new URL(url).hostname === 'oauth2.googleapis.com') return Response.json({ access_token: 'access' });
    if (options.method === 'PATCH') {
      assert.equal(options.headers['If-Match'], '"version"');
      patched = JSON.parse(options.body);
      return Response.json({});
    }
    assert.equal(new URL(url).searchParams.get('singleEvents'), 'true');
    return Response.json({ items: [
      { id: 'appointment', etag: '"version"', summary: 'Приём у врача',
        start: { dateTime: '2026-12-18T16:00:00+03:00' }, end: { dateTime: '2026-12-18T17:00:00+03:00' } },
    ] });
  });
  const listing = await formatAgenda(provider, agendaRange('week', dates, undefined, timeZone));
  assert.match(listing, /2026-12-18 16:00 · Приём у врача/);
  const move = await prepareMove({ title: 'приём врач', date, action: appointment({ due: '2026-12-19', time: undefined }) }, provider, date, timeZone);
  assert.equal(move.durationMinutes, 60);
  assert.equal(move.time, '16:00');
  assert.equal(move.source.id, 'appointment');
  await provider.move(move);
  assert.deepEqual(patched.start, { dateTime: '2026-12-19T13:00:00.000Z', timeZone });
});

test('проверка пересечений называет занятость без записи в календарь', async () => {
  const provider = {
    target: 'mac:test', list: async () => ({ events: [{ id: 'busy', title: 'Семинар' }, { id: 'free', title: 'Без занятости', free: true }] }),
    save() { assert.fail('Проверка пересечений не изменяет календарь'); },
  };
  const actions = scheduleActions([appointment()], provider, timeZone);
  const warnings = await calendarConflicts(actions, provider);
  assert.match(warnings, /Пересечения[\s\S]*Семинар/);
  assert.ok(!warnings.includes('Без занятости'));
});

test('локальный журнал сохраняет календарный повтор между запусками и очищается после подтверждения провайдера', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'calendar-journal-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const provider = macCalendar('local-id', async (request) => {
    assert.equal(request.calendarId, 'local-id');
    assert.equal(request.command, 'save');
    return { status: 'saved' };
  });
  const actions = scheduleActions([appointment()], provider, timeZone);
  const vault = await localVault(root);
  const id = '01234567-0123-4123-8123-0123456789ab';
  assert.deepEqual(await vault.save([], id, actions), []);
  const reopened = await localVault(root);
  const [pending] = await reopened.pendingCalendar();
  assert.equal(pending.id, id);
  assert.deepEqual(await publishEvents(pending.id, pending.actions, provider), { saved: ['Приём у врача'], pending: [] });
  await reopened.finishCalendar(pending.id);
  assert.deepEqual(await reopened.pendingCalendar(), []);
});
