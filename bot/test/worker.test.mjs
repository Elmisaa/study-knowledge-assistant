import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import worker from '../src/worker.mjs';
import { calendar, interpret } from '../src/assistant.mjs';
import { relevantPassages } from '../src/knowledge.mjs';

const fixture = readFileSync(new URL('../../demo-vault/vault/Конспекты/Структура защиты.md', import.meta.url), 'utf8');
const migrations = ['0001_initial.sql', '0002_messenger_ids.sql', '0003_calendar_receipts.sql'].map((name) =>
  readFileSync(new URL(`../migrations/${name}`, import.meta.url), 'utf8'));
const mockActions = [
  { kind: 'task', title: 'Подготовить слайды', body: '', due: '2026-12-18' },
  { kind: 'note', title: 'Начало защиты', body: 'Начать с демонстрации бота.', due: null },
];

function database() {
  const db = new DatabaseSync(':memory:');
  for (const migration of migrations) db.exec(migration);
  return {
    prepare(sql) {
      const statement = db.prepare(sql);
      return {
        bind(...values) {
          return {
            first: async () => statement.get(...values) ?? null,
            run: async () => statement.run(...values),
          };
        },
      };
    },
    batch: async (statements) => Promise.all(statements.map((statement) => statement.run())),
    close: () => db.close(),
  };
}

function setup(t) {
  const files = new Map([['vault/Конспекты/Структура защиты.md', fixture]]);
  const replies = [];
  const pending = [];
  const background = [];
  const ai = [];
  const maxCalls = [];
  const calendarWrites = [];
  let failCalendar = false;
  const event = { kind: 'event', title: 'Приём у врача', body: '', due: '2026-12-18', time: '16:00' };
  let writes = 0;
  let raced = false;
  let raceEnabled = false;
  let staged = [];
  const db = database();
  t.after(() => db.close());

  const env = {
    OWNER_ID: '101',
    TELEGRAM_TOKEN: 'testing',
    WEBHOOK_SECRET: 'test-secret',
    MAX_OWNER_ID: '202',
    MAX_WEBHOOK_SECRET: 'test-max-secret',
    MAX_TOKEN: 'test-max-token',
    GITHUB_REPOSITORY: 'test/vault',
    GITHUB_TOKEN: 'testing',
    TEXT_MODEL: 'gemma-test',
    VOICE_MODEL: 'whisper-test',
    TIME_ZONE: 'Europe/Moscow',
    DB: db,
    UPDATES_QUEUE: { send: async (update) => pending.push(update) },
    AI: {
      async run(name, input) {
        ai.push({ name, input });
        if (input.audio) return { text: 'На пятницу поставь задачу подготовить слайды. Запиши идею про демонстрацию.' };
        if (Array.isArray(input.messages[0].content)) return { response: 'Контрольная 22 декабря. Темы: ряды.' };
        if (input.response_format.json_schema.name === 'grounded_answer') {
          return { choices: [{ message: { content: '{"answer":"Начни с постановки задачи.","sources":[1,99]}' } }] };
        }
        const { text, previousRequest } = JSON.parse(input.messages[1].content);
        if (text.includes('квота')) throw Object.assign(new Error('daily quota'), { status: 429 });
        if (text.includes('защите')) return { response: JSON.stringify({ mode: 'question', query: 'структура защиты' }) };
        if (text.includes('синапсах')) return { response: JSON.stringify({ mode: 'question', query: 'синапсах' }) };
        if (text.includes('приём')) return { response: { mode: 'actions', actions: [mockActions[0], event] } };
        if (text === 'Напомни утром и вечером') return { response: { mode: 'clarify', query: 'На какие часы?' } };
        if (text === 'В 08:00 и 20:00') {
          assert.equal(previousRequest, 'Напомни утром и вечером');
          return { response: { mode: 'actions', actions: ['08:00', '20:00'].map((time) =>
            ({ ...event, kind: 'reminder', title: 'Напоминание', time, repeatDays: 30 })) } };
        }
        return { response: JSON.stringify({ mode: 'actions', actions: mockActions }) };
      },
    },
  };

  t.mock.method(globalThis, 'fetch', async (url, init = {}) => {
    const request = new URL(url);
    const route = decodeURIComponent(request.pathname);
    if (request.hostname === 'oauth2.googleapis.com') return Response.json({ access_token: 'test' });
    if (request.hostname === 'p01-caldav.icloud.com') {
      if (init.method === 'PUT') {
        calendarWrites.push(init.body);
        assert.equal(init.headers['If-None-Match'], '*');
        return new Response(null, { status: 201 });
      }
      assert.equal(init.method, 'REPORT');
      return new Response('<d:multistatus xmlns:d="DAV:"/>', { status: 207 });
    }
    if (request.hostname === 'www.googleapis.com') {
      if (init.method === 'POST') {
        const payload = JSON.parse(init.body);
        calendarWrites.push(payload);
        if (failCalendar) return new Response(null, { status: 503 });
        return Response.json({ id: payload.id });
      }
      return Response.json({ items: [
        { id: 'busy', summary: 'Семинар', start: { dateTime: '2026-12-18T16:00:00+03:00' },
          end: { dateTime: '2026-12-18T17:00:00+03:00' } },
      ] });
    }
    if (request.hostname === 'api.telegram.org') {
      if (route.endsWith('/sendMessage')) {
        replies.push(JSON.parse(init.body));
        return Response.json({ ok: true, result: {} });
      }
      if (route.endsWith('/answerCallbackQuery')) return Response.json({ ok: true, result: true });
      if (route.endsWith('/getFile')) {
        return Response.json({ ok: true, result: { file_path: 'voice/test.oga' } });
      }
      if (route.endsWith('/test.oga')) return new Response(new Uint8Array([79, 103, 103, 83]));
    }
    if (request.hostname === 'platform-api2.max.ru') {
      assert.equal(init.headers.Authorization, 'test-max-token');
      maxCalls.push({ route, params: request.searchParams, body: JSON.parse(init.body) });
      return Response.json({ success: true });
    }
    if (request.hostname === 'audio.okcdn.ru') {
      assert.equal(init.headers?.Authorization, undefined);
      assert.equal(init.redirect, 'manual');
      return new Response(new Uint8Array([79, 103, 103, 83]));
    }
    if (request.hostname === 'photo.okcdn.ru') {
      assert.equal(init.headers?.Authorization, undefined);
      assert.equal(init.redirect, 'manual');
      return new Response(new Uint8Array([255, 216, 255, 224]));
    }
    if (request.hostname === 'api.github.com') {
      assert.equal(init.headers.Authorization, 'Bearer testing');
      const entries = [...files].map(([path, text], index) => ({
        type: 'blob', mode: '100644', path, size: Buffer.byteLength(text), sha: String(index),
      }));
      if (route.endsWith('/git/ref/heads/main')) return Response.json({ object: { sha: 'head' } });
      if (route.endsWith('/git/commits/head')) return Response.json({ tree: { sha: 'base' } });
      if (route.endsWith('/git/trees') && init.method === 'POST') {
        staged = JSON.parse(init.body).tree;
        return Response.json({ sha: 'tree-new' });
      }
      if (route.includes('/git/trees/')) return Response.json({ tree: entries, truncated: false });
      if (route.endsWith('/git/commits') && init.method === 'POST') return Response.json({ sha: 'commit-new' });
      if (route.endsWith('/git/refs/heads/main')) {
        assert.equal(JSON.parse(init.body).force, false);
        if (raceEnabled && !raced) {
          raced = true;
          return new Response(null, { status: 409 });
        }
        writes += 1;
        for (const entry of staged) files.set(entry.path, entry.content);
        return Response.json({});
      }
      if (route.includes('/git/blobs/')) {
        assert.equal(init.headers.Accept, 'application/vnd.github.raw+json');
        return new Response([...files.values()][Number(route.split('/').at(-1))]);
      }
    }
    throw new Error(`Unhandled test request ${route}`);
  });

  const chat = { id: 101, type: 'private' };
  const from = { id: 101 };
  const content = (data) => ({
    chat, from, date: Math.floor(Date.parse('2026-12-16T12:00:00+03:00') / 1000), ...data,
  });
  async function webhook(update, secret = env.WEBHOOK_SECRET) {
    const response = await worker.fetch(new Request('https://worker.example/telegram', {
      method: 'POST',
      headers: { 'X-Telegram-Bot-Api-Secret-Token': secret },
      body: JSON.stringify(update),
    }), env, { waitUntil: (promise) => background.push(promise) });
    await Promise.all(background.splice(0));
    return response;
  }
  const maxBase = { timestamp: Date.parse('2026-12-16T12:00:00+03:00') };
  const maxUser = { user_id: 202, is_bot: false };
  const maxDialog = { chat_type: 'dialog', chat_id: 345, user_id: 202 };

  async function maxWebhook(update, secret = env.MAX_WEBHOOK_SECRET) {
    const response = await worker.fetch(new Request('https://worker.example/max', {
      method: 'POST',
      headers: { 'X-Max-Bot-Api-Secret': secret },
      body: JSON.stringify(update),
    }), env, { waitUntil: (promise) => background.push(promise) });
    await Promise.all(background.splice(0));
    return response;
  }

  async function drain() {
    for (const body of pending.splice(0)) {
      let acknowledged = false;
      await worker.queue({
        messages: [{
          body, attempts: 1,
          ack: () => { acknowledged = true; },
          retry: () => assert.fail('Unexpected queue retry'),
        }],
      }, env);
      assert.ok(acknowledged);
    }
  }
  return {
    files, replies, pending, ai, webhook, drain, content, maxWebhook, maxCalls,
    maxStart: () => ({ ...maxBase, update_type: 'bot_started', user: maxUser, chat_id: 345 }),
    maxMessage: (mid, body) => ({
      ...maxBase, update_type: 'message_created',
      message: { sender: { ...maxUser }, recipient: { ...maxDialog }, body: { mid, ...body } },
    }),
    maxCallback: (id, payload) => ({
      ...maxBase, update_type: 'message_callback',
      callback: { callback_id: id, user: maxUser, payload, ...maxBase },
      message: { recipient: maxDialog },
    }),
    enableRace: () => { raceEnabled = true; },
    calendarWrites,
    failCalendar: (active) => { failCalendar = active; },
    enableGoogle: () => Object.assign(env, {
      GOOGLE_CALENDAR_ID: 'calendar-id', GOOGLE_CLIENT_ID: 'client', GOOGLE_CLIENT_SECRET: 'secret', GOOGLE_REFRESH_TOKEN: 'refresh',
    }),
    enableIcloud: () => Object.assign(env, {
      ICLOUD_USERNAME: 'student@example.test', ICLOUD_APP_PASSWORD: 'test',
      ICLOUD_CALENDAR_URL: 'https://p01-caldav.icloud.com/101/calendars/study/',
    }),
    writes: () => writes,
    callback: (id, data) => ({ update_id: id, callback_query: { id: String(id), from, data, message: { chat } } }),
  };
}

test('MAX читает фото, а задача из подписи сохраняется только после подтверждения', async (t) => {
  const app = setup(t);
  const attachments = [{ type: 'image', payload: { url: 'https://photo.okcdn.ru/test.jpg' } }];
  await app.maxWebhook(app.maxMessage('photo', { attachments }));
  await app.drain();
  assert.match(app.maxCalls.at(-1).body.text, /Контрольная 22 декабря/);
  assert.equal(app.ai[0].input.messages[0].content[1].image_url.url, 'data:image/jpeg;base64,/9j/4A==');
  assert.equal(app.ai.length, 1);
  assert.equal(app.writes(), 0);

  await app.maxWebhook(app.maxMessage('caption', { attachments, text: 'Поставь задачу подготовиться' }));
  await app.drain();
  assert.match(JSON.parse(app.ai.at(-1).input.messages[1].content).imageText, /Темы: ряды/);
  assert.equal(app.writes(), 0);
  const confirmation = app.maxCalls.at(-1).body.attachments[0].payload.buttons[0][0].payload;
  await app.maxWebhook(app.maxCallback('image-save', confirmation));
  await app.drain();
  assert.equal(app.writes(), 1);
});

test('MAX пишет прямо в выбранный календарь iCloud только после подтверждения', async (t) => {
  const app = setup(t);
  app.enableGoogle();
  app.enableIcloud();
  await app.maxWebhook(app.maxMessage('appointment', { text: 'Запиши приём и задачу' }));
  await app.drain();
  const preview = app.maxCalls.at(-1).body;
  assert.match(preview.text, /Календарь iCloud/);
  assert.equal(app.calendarWrites.length, 0);
  const confirmation = preview.attachments[0].payload.buttons[0][0].payload;
  const callback = app.maxCallback('appointment-save', confirmation);
  await app.maxWebhook(callback);
  await app.drain();
  assert.deepEqual(app.calendarWrites.map((entry) => typeof entry), ['string']);
  assert.match(app.calendarWrites[0], /DTSTART:20261218T130000Z/);
  assert.match(app.maxCalls.at(-1).body.text, /Сохранено в календаре iCloud/);
  assert.equal(app.writes(), 1);
  await app.maxWebhook(callback);
  await app.drain();
  assert.equal(app.calendarWrites.length, 1);
});

test('облачный календарь показывает пересечение и после частичного сбоя повторяет только календарь', async (t) => {
  const app = setup(t);
  app.enableGoogle();
  await app.webhook({ update_id: 11, message: app.content({ text: 'Запиши приём и задачу' }) });
  await app.drain();
  assert.match(app.replies.at(-1).text, /Пересечения[\s\S]*Семинар/);
  assert.equal(app.calendarWrites.length, 0);
  const button = app.replies.at(-1).reply_markup.inline_keyboard[0][0].callback_data;
  app.failCalendar(true);
  await app.webhook(app.callback(12, button));
  await app.drain();
  assert.equal(app.writes(), 1);
  assert.match(app.replies.at(-1).text, /Не удалось подтвердить запись в календаре/);
  app.failCalendar(false);
  await app.webhook(app.callback(13, button));
  await app.drain();
  assert.equal(app.writes(), 1);
  assert.equal(app.calendarWrites.length, 2);
  assert.equal(app.calendarWrites[0].id, app.calendarWrites[1].id);
  assert.match(app.replies.at(-1).text, /Сохранено в Google Calendar/);
});

test('облачное уточнение часов сохраняется между сообщениями и готовит две повторяющиеся записи', async (t) => {
  const app = setup(t);
  app.enableGoogle();
  await app.webhook({ update_id: 21, message: app.content({ text: 'Напомни утром и вечером' }) });
  await app.drain();
  assert.match(app.replies.at(-1).text, /На какие часы/);
  await app.webhook({ update_id: 22, message: app.content({ text: 'В 08:00 и 20:00' }) });
  await app.drain();
  assert.match(app.replies.at(-1).text, /08:00[\s\S]*20:00/);
  const button = app.replies.at(-1).reply_markup.inline_keyboard[0][0].callback_data;
  await app.webhook(app.callback(23, button));
  await app.drain();
  assert.equal(app.writes(), 0);
  assert.equal(app.calendarWrites.length, 2);
  assert.ok(app.calendarWrites.every((event) => event.recurrence[0] === 'RRULE:FREQ=DAILY;COUNT=30'));
});

test('голосовое → черновик → подтверждение → два файла одним коммитом', async (t) => {
  const app = setup(t);
  const voice = { update_id: 10101, message: app.content({ voice: { file_id: 'test', duration: 4 } }) };
  assert.equal((await app.webhook(voice)).status, 200);
  assert.equal(app.replies.length, 0);
  await app.drain();
  assert.equal(app.ai[0].name, 'whisper-test');
  assert.match(app.replies.at(-1).text, /2026-12-18/);
  assert.match(app.replies.at(-1).text, /Начало защиты/);
  assert.equal(app.files.size, 1);
  assert.equal(app.writes(), 0);

  app.enableRace();
  const button = app.replies.at(-1).reply_markup.inline_keyboard[0][0].callback_data;
  await app.webhook(app.callback(10102, button));
  await app.drain();
  assert.equal(app.writes(), 1);
  assert.equal(app.files.size, 3);
  assert.match([...app.files.values()].join('\n'), /- \[ \] Подготовить слайды 📅 2026-12-18/);
  assert.match(app.replies.at(-1).text, /Сохранено/);

  await app.webhook(app.callback(10102, button));
  await app.webhook(app.callback(10103, button));
  await app.drain();
  assert.equal(app.writes(), 1);
  assert.equal(app.replies.at(-1).text, 'Уже сохранено.');

  await app.webhook({ update_id: 10104, message: app.content({ text: '/tasks' }) });
  await app.drain();
  assert.match(app.replies.at(-1).text, /Подготовить слайды \(2026-12-18\)/);
  const taskFile = [...app.files.keys()].find((name) => name.includes('/Задачи/'));
  app.files.set(taskFile, app.files.get(taskFile).replace('[ ]', '[x]'));
  await app.webhook({ update_id: 10105, message: app.content({ text: '/tasks' }) });
  await app.drain();
  assert.match(app.replies.at(-1).text, /не найдены/);
});

test('подтверждение после отмены сохраняет хранилище без изменений', async (t) => {
  const app = setup(t);
  await app.webhook({ update_id: 20, message: app.content({ text: 'Запиши задачу и заметку' }) });
  await app.drain();
  await app.webhook(app.callback(21, 'cancel:20'));
  await app.webhook(app.callback(22, 'save:20'));
  await app.drain();
  assert.equal(app.replies.at(-1).text, 'Черновик отменён.');
  assert.equal(app.files.size, 1);
  assert.equal(app.writes(), 0);
});

test('поиск с источником и ответ при отсутствии материала', async (t) => {
  const app = setup(t);
  await app.webhook({ update_id: 31, message: app.content({ text: 'Что у меня написано о защите?' }) });
  await app.drain();
  assert.match(app.replies.at(-1).text, /Начни с постановки задачи/);
  assert.match(app.replies.at(-1).text, /Структура защиты\.md/);
  assert.match(app.replies.at(-1).text, /github\.com\/test\/vault\/blob\/main/);

  await app.webhook({ update_id: 32, message: app.content({ text: 'Что написано о синапсах?' }) });
  await app.drain();
  assert.match(app.replies.at(-1).text, /недостаточно сведений/);
  assert.equal(app.ai.length, 3);
});

test('чужой пользователь и неверный секрет не попадают в очередь', async (t) => {
  const app = setup(t);
  const update = { update_id: 41, message: app.content({ text: '/tasks' }) };
  assert.equal((await app.webhook(update, 'bad')).status, 403);
  update.message.from.id = 105;
  assert.equal((await app.webhook(update)).status, 200);
  assert.equal(app.pending.length, 0);
});

test('достижение квоты сообщает об ошибке и не создаёт файлов', async (t) => {
  const app = setup(t);
  await app.webhook({ update_id: 51, message: app.content({ text: 'квота' }) });
  await app.drain();
  assert.match(app.replies.at(-1).text, /Достигнут лимит/);
  assert.equal(app.writes(), 0);
});

test('фильтр поиска и граница недели в часовом поясе', () => {
  const hits = relevantPassages([{ path: 'Структура защиты.md', text: fixture }], 'подготовка защиты');
  assert.equal(hits[0].path, 'Структура защиты.md');
  assert.equal(relevantPassages([{ path: 'Структура защиты.md', text: fixture }], 'исландские вулканы').length, 0);
  assert.deepEqual(calendar('Europe/Moscow', Date.parse('2026-12-14T00:15:00+03:00')), {
    today: '2026-12-14', endOfWeek: '2026-12-20',
  });
});

test('несуществующая дата отвергается до создания черновика', async () => {
  const env = {
    TEXT_MODEL: 'test',
    AI: { run: async () => ({ response: { mode: 'actions', actions: [
      { kind: 'task', title: 'Сделать задачу', body: '', due: '2026-02-30' },
    ] } }) },
  };
  await assert.rejects(interpret(env, 'Напомни о задаче 30 февраля', '2026-02-19'), /Уточни срок/);
});

test('MAX и Telegram используют одну базу и разные черновики', async (t) => {
  const app = setup(t);
  await app.maxWebhook(app.maxStart());
  await app.drain();
  assert.match(app.maxCalls.at(-1).body.text, /Пришли голосовое или текст/);

  const voice = app.maxMessage('10101', {
    attachments: [{ type: 'audio', payload: { url: 'https://audio.okcdn.ru/example.oga?signature=test' } }],
  });
  await app.maxWebhook(voice);
  await app.maxWebhook(voice);
  await app.webhook({ update_id: 10101, message: app.content({ text: 'Запиши задачу и заметку' }) });
  await app.drain();

  assert.equal(app.ai.filter(({ name }) => name === 'whisper-test').length, 1);
  const maxButtons = app.maxCalls.at(-1).body.attachments[0].payload.buttons[0];
  const maxButton = maxButtons[0].payload;
  assert.equal(maxButtons[0].type, 'callback');
  assert.match(maxButton, /^save:max-[a-f0-9]{32}$/);
  assert.equal(app.replies.at(-1).reply_markup.inline_keyboard[0][0].callback_data, 'save:10101');
  assert.equal(app.maxCalls.at(-1).params.get('user_id'), '202');

  await app.maxWebhook(app.maxCallback('cross-channel', 'save:10101'));
  await app.webhook(app.callback(10102, maxButton));
  await app.drain();
  assert.equal(app.writes(), 0);

  const confirm = app.maxCallback('save-max', maxButton);
  await app.maxWebhook(confirm);
  await app.maxWebhook(confirm);
  await app.drain();
  assert.equal(app.maxCalls.filter(({ route, params }) => route === '/answers' && params.get('callback_id') === 'save-max').length, 2);
  assert.equal(app.writes(), 1);
  assert.ok([...app.files].some(([path]) => path.startsWith('vault/Задачи/max-')));

  await app.webhook(app.callback(10103, 'save:10101'));
  await app.drain();
  assert.equal(app.writes(), 2);
  assert.ok([...app.files].some(([path]) => path.startsWith('vault/Задачи/10101-')));
  await app.maxWebhook(app.maxMessage('tasks', { text: '/tasks' }));
  await app.drain();
  assert.match(app.maxCalls.at(-1).body.text, /Подготовить слайды/);

  await app.maxWebhook(app.maxMessage('question', { text: 'Что у меня записано о защите?' }));
  await app.drain();
  assert.match(app.maxCalls.at(-1).body.text, /Структура защиты\.md/);
});

test('MAX фильтрует чужой ID, групповой чат и внешние ссылки на аудио', async (t) => {
  const app = setup(t);
  const request = app.maxMessage('invalid', { text: 'Секретный запрос' });
  assert.equal((await app.maxWebhook(request, 'wrong')).status, 403);
  request.message.sender.user_id = 999;
  await app.maxWebhook(request);
  request.message.sender.user_id = 202;
  request.message.recipient.chat_type = 'chat';
  await app.maxWebhook(request);
  assert.equal(app.pending.length, 0);

  const voice = app.maxMessage('external', {
    attachments: [{ type: 'audio', payload: { url: 'https://okcdn.ru.example.org/audio' } }],
  });
  await app.maxWebhook(voice);
  await app.drain();
  assert.match(app.maxCalls.at(-1).body.text, /Не удалось получить аудио/);
  assert.equal(app.ai.length, 0);
});

test('миграция сохраняет идентификаторы и состояние существующих черновиков Telegram', () => {
  const db = new DatabaseSync(':memory:');
  try {
    db.exec(migrations[0]);
    db.exec("INSERT INTO updates VALUES (17, 'lease', 50, 1, 100)");
    db.exec("INSERT INTO drafts VALUES (16, 'saving', '[]', 17, 50, 100)");
    db.exec(migrations[1]);
    assert.deepEqual({ ...db.prepare('SELECT id, finished FROM updates').get() }, { id: '17', finished: 1 });
    assert.deepEqual({ ...db.prepare('SELECT id, state, holder FROM drafts').get() }, {
      id: '16', state: 'saving', holder: '17',
    });
    db.exec("INSERT INTO updates VALUES ('max-17', 'new', 50, 0, 100)");
    assert.equal(db.prepare('SELECT COUNT(*) AS count FROM updates').get().count, 2);
  } finally {
    db.close();
  }
});

test('потребитель очереди принимает ранее отправленные события Telegram', async (t) => {
  const app = setup(t);
  app.pending.push({ update_id: 200, message: app.content({ text: '/start' }) });
  await app.drain();
  assert.match(app.replies[0].text, /Пришли голосовое или текст/);
});
