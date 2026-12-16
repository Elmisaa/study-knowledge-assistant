const [workerUrl] = process.argv.slice(2);
const token = process.env.TELEGRAM_TOKEN;
const secret = process.env.WEBHOOK_SECRET;
if (!workerUrl || !token || !secret || !/^[\w-]{1,256}$/.test(secret)) {
  console.error('Нужны HTTPS-адрес Worker и переменные TELEGRAM_TOKEN, WEBHOOK_SECRET.');
  process.exit(1);
}
const url = new URL('/telegram', workerUrl);
if (url.protocol !== 'https:') throw new Error('Нужен HTTPS-адрес Worker');
try {
  const response = await fetch(`https://api.telegram.org/bot${token}/setWebhook`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      url: url.href,
      secret_token: secret,
      allowed_updates: ['message', 'callback_query'],
    }),
  });
  const result = await response.json();
  if (!response.ok || !result.ok) throw new Error(`HTTP ${response.status}`);
  console.log('Webhook зарегистрирован.');
} catch {
  console.error('Telegram не зарегистрировал webhook. Проверь аккаунт бота, токен и адрес Worker.');
  process.exitCode = 1;
}
