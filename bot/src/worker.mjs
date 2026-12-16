import { answer, calendar, interpret, textLimit, transcribe } from './assistant.mjs';
import { relevantPassages, vault } from './github.mjs';
import { telegram, UserError } from './telegram.mjs';

const DAY = 86_400_000;
const LEASE_MS = 90_000;

const help = 'Пришли голосовое или текст. Я могу создать задачу или заметку, предложить план и найти информацию по заметкам. Команда /tasks показывает открытые задачи. Записи сохраняются после подтверждения.';
const inputOf = (update) => update.callback_query?.message ?? update.message;

async function preview(tg, db, chatId, id, actions, transcript) {
  const draft = await db.prepare(
    'INSERT INTO drafts(id, actions, expires_at) VALUES (?, ?, ?) ON CONFLICT(id) DO NOTHING RETURNING actions',
  ).bind(id, JSON.stringify(actions), Date.now() + DAY).first();
  const current = draft ?? await db.prepare('SELECT actions, state FROM drafts WHERE id = ?').bind(id).first();
  if (current.state && current.state !== 'pending') return;
  const items = JSON.parse(current.actions).map((action, index) => {
    const type = action.kind === 'task' ? 'задача' : 'заметка';
    return `${index + 1}. ${type}: ${action.title}${action.due ? ` — ${action.due}` : ''}${action.body ? `\n${action.body}` : ''}`;
  });
  const prefix = transcript ? `Распознала: «${textLimit(transcript, 380)}»\n\n` : '';
  await tg.send(chatId, `${prefix}Проверь перед сохранением\n\n${items.join('\n\n')}`, [
    { text: 'Сохранить', callback_data: `save:${id}` },
    { text: 'Отмена', callback_data: `cancel:${id}` },
  ]);
}

async function handleCallback(tg, env, updateId, chatId, callback) {
  const match = /^(save|cancel):(\d+)$/.exec(callback.data ?? '');
  if (!match) return;
  const [, operation, inputId] = match;
  const id = Number(inputId);
  const now = Date.now();
  const db = env.DB;
  if (operation === 'cancel') {
    const canceled = await db.prepare(
      "UPDATE drafts SET state = 'canceled', actions = '[]' WHERE id = ? AND state = 'pending' AND expires_at > ? RETURNING id",
    ).bind(id, now).first();
    await tg.send(chatId, canceled ? 'Отменено.' : 'Этот черновик уже обработан, обрабатывается или устарел.');
    return;
  }

  const draft = await db.prepare(
    "UPDATE drafts SET state = 'saving', locked_until = ?, holder = ? WHERE id = ? AND expires_at > ? AND (state = 'pending' OR (state = 'saving' AND (locked_until < ? OR holder = ?))) RETURNING actions",
  ).bind(now + LEASE_MS, updateId, id, now, now, updateId).first();
  if (!draft) {
    const row = await db.prepare('SELECT state FROM drafts WHERE id = ? AND expires_at > ?').bind(id, now).first();
    const status = { saved: 'Уже сохранено.', canceled: 'Черновик отменён.', saving: 'Записи уже сохраняются.' };
    await tg.send(chatId, status[row?.state] ?? 'Черновик устарел. Пришли запрос ещё раз.');
    return;
  }

  const storage = vault(env);
  let paths;
  try {
    paths = await storage.save(id, JSON.parse(draft.actions));
  } catch (error) {
    await db.prepare("UPDATE drafts SET state = 'pending', holder = NULL, locked_until = NULL WHERE id = ? AND holder = ?")
      .bind(id, updateId).run();
    throw error;
  }
  await db.prepare("UPDATE drafts SET state = 'saved', actions = '[]' WHERE id = ? AND holder = ?")
    .bind(id, updateId).run();
  await tg.send(chatId, `Сохранено в хранилище Obsidian\n${paths.map((path) => path.split('/').slice(-2).join('/')).join('\n')}`);
}

function openTasks(files, period, dates) {
  return files.flatMap(({ text }) => text.split(/\r?\n/).flatMap((line) => {
    const match = /^\s*- \[ \] (.+?)(?:\s+📅 (\d{4}-\d{2}-\d{2}))?\s*$/.exec(line);
    if (!match) return [];
    const [, title, due] = match;
    if (period === 'week' && (!due || due < dates.today || due > dates.endOfWeek)) return [];
    return [{ title: textLimit(title, 110), due }];
  })).sort((first, second) => (first.due || '9999').localeCompare(second.due || '9999'));
}

async function showTasks(tg, storage, chatId, period, dates) {
  const { files, limited } = await storage.list({ tasksOnly: true });
  const tasks = openTasks(files, period, dates);
  const rows = tasks.slice(0, 20).map(({ title, due }) => `— ${title}${due ? ` (${due})` : ''}`);
  const suffix = limited || tasks.length > 20 ? '\nПоказана часть списка.' : '';
  await tg.send(chatId, rows.length ? `Открытые задачи\n${rows.join('\n')}${suffix}` : `Открытые задачи не найдены.${suffix}`);
}

async function fromKnowledge(tg, storage, env, chatId, text, query) {
  const { files, limited } = await storage.list({ query });
  const passages = relevantPassages(files, query);
  const result = passages.length ? await answer(env, text, passages) : null;
  const suffix = limited ? '\nПроверена часть хранилища.' : '';
  if (!result) {
    await tg.send(chatId, `В заметках пока недостаточно сведений для ответа.${suffix}`);
    return;
  }
  const sources = result.paths.map((path) => `— ${path.split('/').at(-1)}\n${storage.url(path)}`);
  await tg.send(chatId, `${result.text}\n\nИсточники\n${sources.join('\n')}${suffix}`);
}

async function handleUpdate(env, update, tg) {
  const chatId = inputOf(update).chat.id;
  try {
    if (update.callback_query) {
      await handleCallback(tg, env, update.update_id, chatId, update.callback_query);
      return;
    }
    const message = update.message;
    let text = message.text?.trim();
    if (/^\/(start|help)(?:@\w+)?(?:\s|$)/.test(text ?? '')) {
      await tg.send(chatId, help);
      return;
    }
    const dates = calendar(env.TIME_ZONE || 'Europe/Moscow', message.date * 1000 || Date.now());
    if (/^\/tasks(?:@\w+)?(?:\s|$)/.test(text ?? '')) {
      await showTasks(tg, vault(env), chatId, 'all', dates);
      return;
    }
    if (message.voice) text = await transcribe(env, await tg.audio(message.voice));
    if (!text) throw new UserError('Отправь голосовое или текстовое сообщение.');
    const intent = await interpret(env, textLimit(text, 2500), dates.today);
    if (intent.mode === 'actions') {
      await preview(tg, env.DB, chatId, update.update_id, intent.actions, message.voice && text);
    } else if (intent.mode === 'tasks') {
      await showTasks(tg, vault(env), chatId, intent.period, dates);
    } else if (intent.mode === 'question') {
      await fromKnowledge(tg, vault(env), env, chatId, text, intent.query || text);
    } else {
      await tg.send(chatId, intent.query || 'Уточни, пожалуйста, что нужно сделать.');
    }
  } catch (error) {
    if (!(error instanceof UserError)) throw error;
    await tg.send(chatId, error.message);
  }
}

function authorized(update, env) {
  const message = inputOf(update);
  const sender = update.callback_query?.from ?? message?.from;
  return Boolean(env.OWNER_ID && message?.chat?.type === 'private'
    && String(sender?.id) === env.OWNER_ID && String(message.chat.id) === env.OWNER_ID);
}

export default {
  async fetch(request, env, ctx) {
    if (new URL(request.url).pathname !== '/telegram') return new Response('Not found', { status: 404 });
    if (request.method !== 'POST') return new Response('Method not allowed', { status: 405 });
    if (!env.WEBHOOK_SECRET || request.headers.get('X-Telegram-Bot-Api-Secret-Token') !== env.WEBHOOK_SECRET) {
      return new Response('Forbidden', { status: 403 });
    }
    let update;
    try {
      update = await request.json();
    } catch {
      return new Response('Bad request', { status: 400 });
    }
    if (!update || !Number.isSafeInteger(update.update_id) || !authorized(update, env)) return new Response('OK');
    await env.UPDATES_QUEUE.send(update);
    if (update.callback_query) {
      ctx.waitUntil(telegram(env).acknowledge(update.callback_query.id).catch(() => {}));
    }
    return new Response('OK');
  },

  async queue(batch, env) {
    const tg = telegram(env);
    const db = env.DB;
    for (const message of batch.messages) {
      const update = message.body;
      if (!authorized(update, env)) {
        message.ack();
        continue;
      }
      const id = update.update_id;
      const now = Date.now();
      const lease = crypto.randomUUID();
      try {
        const row = await db.prepare(
          'INSERT INTO updates(id, lease, locked_until, expires_at) VALUES (?, ?, ?, ?) ON CONFLICT(id) DO UPDATE SET lease=excluded.lease, locked_until=excluded.locked_until WHERE updates.finished=0 AND updates.locked_until < ? RETURNING id',
        ).bind(id, lease, now + LEASE_MS, now + 2 * DAY, now).first();
        if (!row) {
          const existing = await db.prepare('SELECT finished FROM updates WHERE id = ?').bind(id).first();
          if (existing?.finished) message.ack();
          else message.retry({ delaySeconds: 95 });
          continue;
        }

        await handleUpdate(env, update, tg);
        await db.prepare('UPDATE updates SET finished = 1 WHERE id = ? AND lease = ?').bind(id, lease).run();
        message.ack();
        if (id % 100 === 0) {
          await db.batch([
            db.prepare('DELETE FROM updates WHERE expires_at < ?').bind(now),
            db.prepare('DELETE FROM drafts WHERE expires_at < ?').bind(now),
          ]).catch(() => {});
        }
      } catch {
        if (message.attempts >= 4) {
          await tg.send(inputOf(update).chat.id, 'Сервис временно недоступен. Повтори запрос или нажми «Сохранить» ещё раз, если подтверждала черновик.').catch(() => {});
          await db.prepare('UPDATE updates SET finished = 1 WHERE id = ? AND lease = ?').bind(id, lease).run().catch(() => {});
          message.ack();
        } else {
          await db.prepare('UPDATE updates SET locked_until = 0 WHERE id = ? AND lease = ?').bind(id, lease).run().catch(() => {});
          message.retry({ delaySeconds: 5 * message.attempts });
        }
      }
    }
  },
};
