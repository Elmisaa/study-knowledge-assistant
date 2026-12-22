import { checkVoiceDuration, checkVoiceSize, readImage, readVoice, UserError } from './media.mjs';

export const MAX_API = 'https://platform-api2.max.ru';
const MAX_CDN_DOMAINS = ['max.ru', 'oneme.ru', 'okcdn.ru'];

export function maxMediaUrl(value, kind = 'audio') {
  try {
    const url = new URL(value);
    if (url.protocol === 'https:' && !url.username && !url.password && !url.port
      && MAX_CDN_DOMAINS.some((domain) => url.hostname === domain || url.hostname.endsWith(`.${domain}`))) {
      return url;
    }
  } catch {}
  if (kind === 'image') throw new UserError('Не удалось получить фото из MAX. Пришли его ещё раз.');
  throw new UserError('Не удалось получить аудио из MAX. Пришли голосовое ещё раз или отправь текст.');
}

async function eventId(kind, value) {
  const hash = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(`${kind}:${value}`));
  const hex = Array.from(new Uint8Array(hash).subarray(0, 16), (byte) => byte.toString(16).padStart(2, '0')).join('');
  return `max-${hex}`;
}

const validUserId = (id) => (Number.isSafeInteger(id) && id > 0) || (typeof id === 'string' && /^[1-9]\d{0,18}$/.test(id));

export async function maxEvent(payload, env) {
  const kind = payload?.update_type;
  if (!env.MAX_OWNER_ID || !Number.isSafeInteger(payload?.timestamp)) return null;
  const message = payload.message;
  const callback = payload.callback;
  const user = kind === 'message_callback' ? callback?.user
    : kind === 'message_created' ? message?.sender
    : kind === 'bot_started' ? payload.user : null;
  if (!validUserId(user?.user_id) || user.is_bot || String(user.user_id) !== env.MAX_OWNER_ID) return null;

  const base = { channel: 'max', recipient: String(user.user_id), timestamp: payload.timestamp };
  if (kind === 'bot_started') {
    return { ...base, id: await eventId(kind, `${base.recipient}:${payload.timestamp}`), text: '/start' };
  }
  if (message?.recipient?.chat_type !== 'dialog') return null;
  if (kind === 'message_callback' && typeof callback.callback_id === 'string' && callback.callback_id
    && typeof callback.payload === 'string') {
    return {
      ...base,
      id: await eventId(kind, `${callback.callback_id}:${callback.timestamp ?? payload.timestamp}:${callback.payload}`),
      callback: { id: callback.callback_id, data: callback.payload },
    };
  }
  if (kind !== 'message_created' || typeof message.body?.mid !== 'string' || !message.body.mid) return null;
  const attachments = Array.isArray(message.body.attachments) ? message.body.attachments : [];
  const attachment = attachments.find((item) => item?.type === 'audio');
  const images = attachments.filter((item) => item?.type === 'image').slice(0, 2);
  return {
    ...base,
    id: await eventId(kind, message.body.mid),
    text: typeof message.body.text === 'string' ? message.body.text : '',
    voice: attachment?.payload ?? undefined,
    ...(images.length ? { images: images.map((item) => {
      const url = item.payload?.url;
      return typeof url === 'string' && url.length <= 4096 ? url : null;
    }) } : {}),
  };
}

export function maxMessenger(env, request = fetch) {
  async function relay(payload) {
    const url = new URL(env.MAX_RELAY_URL);
    if (url.protocol !== 'https:' || url.username || url.password) throw new Error('Invalid MAX_RELAY_URL');
    return request(url, {
      method: 'POST',
      redirect: 'manual',
      headers: { Authorization: `Bearer ${env.MAX_RELAY_SECRET}`, 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    });
  }

  async function call(operation, query, body) {
    let response;
    if (env.MAX_RELAY_URL) {
      response = await relay({ operation, query, body });
    } else {
      const url = new URL(`/${operation}`, MAX_API);
      url.search = new URLSearchParams(query);
      response = await request(url, {
        method: 'POST',
        redirect: 'manual',
        headers: { Authorization: env.MAX_TOKEN, 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      });
    }
    if (!response.ok) throw new Error(`MAX ${operation}: ${response.status}`);
    const result = await response.json();
    if (result.success === false) throw new Error(`MAX ${operation}: API error`);
    return result;
  }

  return {
    send(userId, text, buttons) {
      const output = String(text);
      const clipped = output.length > 4000 ? `${output.slice(0, 3999).replace(/[\uD800-\uDBFF]$/, '')}…` : output;
      return call('messages', { user_id: userId, disable_link_preview: 'true' }, {
        text: clipped,
        ...(buttons ? { attachments: [{
          type: 'inline_keyboard',
          payload: { buttons: [buttons.map((button) => ({ type: 'callback', text: button.text, payload: button.data }))] },
        }] } : {}),
      });
    },
    acknowledge(callbackId) {
      return call('answers', { callback_id: callbackId }, { notification: 'Запрос принят' });
    },
    async audio(voice) {
      checkVoiceDuration(voice.duration);
      checkVoiceSize(voice.size);
      const url = maxMediaUrl(voice.url);
      const response = env.MAX_RELAY_URL
        ? await relay({ operation: 'audio', url: url.href })
        : await request(url, { redirect: 'manual' });
      if (response.status === 400) throw new UserError('Не удалось получить аудио из MAX. Отправь голосовое ещё раз.');
      return readVoice(response);
    },
    async image(source) {
      const url = maxMediaUrl(source, 'image');
      const response = env.MAX_RELAY_URL
        ? await relay({ operation: 'image', url: url.href })
        : await request(url, { redirect: 'manual', signal: AbortSignal.timeout(12_000) });
      return readImage(response);
    },
  };
}
