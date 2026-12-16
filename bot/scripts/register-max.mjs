import { MAX_API } from '../src/max.mjs';

const [argument] = process.argv.slice(2);
const token = process.env.MAX_TOKEN;
const secret = process.env.MAX_WEBHOOK_SECRET;

async function maxRequest(path, body) {
  const url = new URL(path, MAX_API);
  const response = await fetch(url, {
    method: body ? 'POST' : 'GET',
    redirect: 'error',
    headers: { Authorization: token, 'Content-Type': 'application/json' },
    body: body ? JSON.stringify(body) : undefined,
  });
  const result = await response.json();
  if (!response.ok || result.success === false) throw new Error(`HTTP ${response.status}`);
  return result;
}

async function main() {
  if (!token || !argument) throw new Error('Нужны MAX_TOKEN и HTTPS-адрес Worker либо флаг --owner.');
  if (argument === '--owner') {
    const { updates } = await maxRequest('/updates?limit=20&timeout=0&types=bot_started,message_created');
    const ids = updates.flatMap((update) => {
      const user = update.update_type === 'bot_started' ? update.user
        : update.message?.recipient?.chat_type === 'dialog' ? update.message.sender : null;
      return user && !user.is_bot && Number.isSafeInteger(user.user_id) ? [String(user.user_id)] : [];
    });
    console.log(ids.length ? `MAX ID из личных событий: ${[...new Set(ids)].join(', ')}`
      : 'Открой личный чат с ботом и отправь /start, затем повтори команду.');
    return;
  }
  const url = new URL('/max', argument);
  if (url.protocol !== 'https:' || url.port || url.username || url.password || !/^[\w-]{5,256}$/.test(secret ?? '')) {
    throw new Error('Нужны HTTPS-адрес Worker и MAX_WEBHOOK_SECRET от 5 до 256 допустимых символов.');
  }
  const result = await maxRequest('/subscriptions', {
    url: url.href,
    secret,
    update_types: ['message_created', 'message_callback', 'bot_started'],
  });
  if (result.success !== true) throw new Error('MAX не подтвердил регистрацию вебхука.');
  console.log('Вебхук MAX зарегистрирован.');
}

try {
  await main();
} catch (error) {
  if (error instanceof TypeError && error.cause?.code) {
    console.error(`Не удалось подключиться к MAX (${error.cause.code}). Проверь доверенный сертификат и сеть.`);
  } else {
    console.error(error instanceof Error ? error.message : 'Ошибка подключения MAX.');
  }
  process.exitCode = 1;
}
