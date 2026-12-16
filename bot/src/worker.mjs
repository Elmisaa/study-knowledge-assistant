import { answer, calendar, interpret, textLimit, transcribe } from './assistant.mjs';
import { relevantPassages, vault } from './github.mjs';
import { maxEvent, maxMessenger } from './max.mjs';
import { UserError } from './media.mjs';
import { telegram } from './telegram.mjs';

const DAY = 86_400_000;
const LEASE_MS = 90_000;

const help = 'Пришли голосовое или текст. Я могу создать задачу или заметку, предложить план и найти информацию по заметкам. Команда /tasks показывает открытые задачи. Записи сохраняются после подтверждения.';
const channels = {
  '/telegram': { kind: 'telegram', header: 'X-Telegram-Bot-Api-Secret-Token', secret: 'WEBHOOK_SECRET', parse: telegramEvent },
  '/max': { kind: 'max', header: 'X-Max-Bot-Api-Secret', secret: 'MAX_WEBHOOK_SECRET', parse: maxEvent },
};

function telegramEvent(payload, env) {
  const callback = payload?.callback_query;
  const message = callback?.message ?? payload?.message;
  const sender = callback?.from ?? message?.from;
  if (!Number.isSafeInteger(payload?.update_id) || payload.update_id < 0 || !env.OWNER_ID
    || message?.chat?.type !== 'private' || String(sender?.id) !== env.OWNER_ID
    || String(message.chat.id) !== env.OWNER_ID) return null;
  return {
    channel: 'telegram',
    recipient: message.chat.id,
    id: String(payload.update_id),
    timestamp: message.date * 1000,
    text: message.text,
    voice: message.voice,
    callback: callback && { id: callback.id, data: callback.data },
  };
}

function messenger(channel, env) {
  return channel === 'max' ? maxMessenger(env) : telegram(env);
}

function configured(channel, env) {
  if (channel === 'max') return env.MAX_OWNER_ID && (env.MAX_RELAY_URL ? env.MAX_RELAY_SECRET : env.MAX_TOKEN);
  return env.OWNER_ID && env.TELEGRAM_TOKEN;
}

async function preview(client, db, chatId, id, actions, transcript) {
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
  await client.send(chatId, `${prefix}Проверь перед сохранением\n\n${items.join('\n\n')}`, [
    { text: 'Сохранить', data: `save:${id}` },
    { text: 'Отмена', data: `cancel:${id}` },
  ]);
}

async function handleCallback(client, env, update) {
  const { id: updateId, recipient: chatId, callback } = update;
  const match = /^(save|cancel):(\d+|max-[a-f0-9]{32})$/.exec(callback.data ?? '');
  if (!match) return;
  const [, operation, id] = match;
  if ((update.channel === 'max') !== id.startsWith('max-')) return;
  const now = Date.now();
  const db = env.DB;
  if (operation === 'cancel') {
    const canceled = await db.prepare(
      "UPDATE drafts SET state = 'canceled', actions = '[]' WHERE id = ? AND state = 'pending' AND expires_at > ? RETURNING id",
    ).bind(id, now).first();
    await client.send(chatId, canceled ? 'Отменено.' : 'Этот черновик уже обработан, обрабатывается или устарел.');
    return;
  }

  const draft = await db.prepare(
    "UPDATE drafts SET state = 'saving', locked_until = ?, holder = ? WHERE id = ? AND expires_at > ? AND (state = 'pending' OR (state = 'saving' AND (locked_until < ? OR holder = ?))) RETURNING actions",
  ).bind(now + LEASE_MS, updateId, id, now, now, updateId).first();
  if (!draft) {
    const row = await db.prepare('SELECT state FROM drafts WHERE id = ? AND expires_at > ?').bind(id, now).first();
    const status = { saved: 'Уже сохранено.', canceled: 'Черновик отменён.', saving: 'Записи уже сохраняются.' };
    await client.send(chatId, status[row?.state] ?? 'Черновик устарел. Пришли запрос ещё раз.');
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
  await client.send(chatId, `Сохранено в хранилище Obsidian\n${paths.map((path) => path.split('/').slice(-2).join('/')).join('\n')}`);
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

async function showTasks(client, storage, chatId, period, dates) {
  const { files, limited } = await storage.list({ tasksOnly: true });
  const tasks = openTasks(files, period, dates);
  const rows = tasks.slice(0, 20).map(({ title, due }) => `— ${title}${due ? ` (${due})` : ''}`);
  const suffix = limited || tasks.length > 20 ? '\nПоказана часть списка.' : '';
  await client.send(chatId, rows.length ? `Открытые задачи\n${rows.join('\n')}${suffix}` : `Открытые задачи не найдены.${suffix}`);
}

async function fromKnowledge(client, storage, env, chatId, text, query) {
  const { files, limited } = await storage.list({ query });
  const passages = relevantPassages(files, query);
  const result = passages.length ? await answer(env, text, passages) : null;
  const suffix = limited ? '\nПроверена часть хранилища.' : '';
  if (!result) {
    await client.send(chatId, `В заметках пока недостаточно сведений для ответа.${suffix}`);
    return;
  }
  const sources = result.paths.map((path) => `— ${path.split('/').at(-1)}\n${storage.url(path)}`);
  await client.send(chatId, `${result.text}\n\nИсточники\n${sources.join('\n')}${suffix}`);
}

async function handleUpdate(env, update, client) {
  const chatId = update.recipient;
  try {
    if (update.callback) {
      await handleCallback(client, env, update);
      return;
    }
    let text = update.text?.trim();
    if (/^\/(start|help)(?:@\w+)?(?:\s|$)/.test(text ?? '')) {
      await client.send(chatId, help);
      return;
    }
    const dates = calendar(env.TIME_ZONE || 'Europe/Moscow', update.timestamp || Date.now());
    if (/^\/tasks(?:@\w+)?(?:\s|$)/.test(text ?? '')) {
      await showTasks(client, vault(env), chatId, 'all', dates);
      return;
    }
    if (update.voice) text = await transcribe(env, await client.audio(update.voice));
    if (!text) throw new UserError('Отправь голосовое или текстовое сообщение.');
    const intent = await interpret(env, textLimit(text, 2500), dates.today);
    if (intent.mode === 'actions') {
      await preview(client, env.DB, chatId, update.id, intent.actions, update.voice && text);
    } else if (intent.mode === 'tasks') {
      await showTasks(client, vault(env), chatId, intent.period, dates);
    } else if (intent.mode === 'question') {
      await fromKnowledge(client, vault(env), env, chatId, text, intent.query || text);
    } else {
      await client.send(chatId, intent.query || 'Уточни, пожалуйста, что нужно сделать.');
    }
  } catch (error) {
    if (!(error instanceof UserError)) throw error;
    await client.send(chatId, error.message);
  }
}

export default {
  async fetch(request, env, ctx) {
    const channel = channels[new URL(request.url).pathname];
    if (!channel) return new Response('Not found', { status: 404 });
    if (request.method !== 'POST') return new Response('Method not allowed', { status: 405 });
    if (!env[channel.secret] || request.headers.get(channel.header) !== env[channel.secret]) {
      return new Response('Forbidden', { status: 403 });
    }
    if (!configured(channel.kind, env)) return new Response('Channel unavailable', { status: 503 });
    let payload;
    try {
      payload = await request.json();
    } catch {
      return new Response('Bad request', { status: 400 });
    }
    const update = await channel.parse(payload, env);
    if (!update) return new Response('OK');
    await env.UPDATES_QUEUE.send(update);
    if (update.callback) {
      ctx.waitUntil(messenger(update.channel, env).acknowledge(update.callback.id).catch(() => {}));
    }
    return new Response('OK');
  },

  async queue(batch, env) {
    const db = env.DB;
    for (const message of batch.messages) {
      // Deployments may leave Telegram events queued in the previous format.
      const update = message.body?.channel ? message.body : telegramEvent(message.body, env);
      const ownerId = update?.channel === 'max' ? env.MAX_OWNER_ID : env.OWNER_ID;
      if (!update || !ownerId || String(update.recipient) !== ownerId || !configured(update.channel, env)) {
        message.ack();
        continue;
      }
      const id = update.id;
      const adapter = messenger(update.channel, env);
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

        await handleUpdate(env, update, adapter);
        await db.prepare('UPDATE updates SET finished = 1 WHERE id = ? AND lease = ?').bind(id, lease).run();
        message.ack();
        if (id.startsWith('max-') ? id.endsWith('00') : Number(id) % 100 === 0) {
          await db.batch([
            db.prepare('DELETE FROM updates WHERE expires_at < ?').bind(now),
            db.prepare('DELETE FROM drafts WHERE expires_at < ?').bind(now),
          ]).catch(() => {});
        }
      } catch {
        if (message.attempts >= 4) {
          await adapter.send(update.recipient, 'Сервис временно недоступен. Повтори запрос или нажми «Сохранить» ещё раз, если подтверждала черновик.').catch(() => {});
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
