import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import { createServer } from 'node:http';
import { readFile, writeFile } from 'node:fs/promises';
import { once } from 'node:events';
import { GOOGLE_SCOPE, TOKEN_URL } from '../src/google-calendar.mjs';

async function authorize(clientFile, output, calendarId) {
  const { installed } = JSON.parse(await readFile(clientFile, 'utf8'));
  if (!installed?.client_id || !installed.client_secret) throw new Error('Нужен JSON клиента OAuth типа Desktop app.');
  const verifier = randomBytes(48).toString('base64url');
  const state = randomBytes(32).toString('hex');
  const server = createServer();
  server.listen(0, '127.0.0.1');
  try {
    await once(server, 'listening');
    const callback = `http://127.0.0.1:${server.address().port}/oauth`;
    const link = new URL('https://accounts.google.com/o/oauth2/v2/auth');
    link.search = new URLSearchParams({
      client_id: installed.client_id, redirect_uri: callback, response_type: 'code',
      scope: GOOGLE_SCOPE, access_type: 'offline', prompt: 'consent', state,
      code_challenge: createHash('sha256').update(verifier).digest('base64url'), code_challenge_method: 'S256',
    });
    console.log('Открой ссылку в браузере и выдай доступ к событиям своего календаря.\n' + link);
    const code = await new Promise((resolve, reject) => {
      const timeout = setTimeout(() => reject(new Error('Время подтверждения истекло. Запусти команду ещё раз.')), 600_000);
      server.on('request', (request, response) => {
        const url = new URL('http://127.0.0.1' + request.url);
        const actual = url.searchParams.get('state') ?? '';
        response.setHeader('Content-Type', 'text/plain; charset=utf-8');
        if (request.method !== 'GET' || url.pathname !== '/oauth' || !/^[a-f0-9]{64}$/.test(actual)
          || !timingSafeEqual(Buffer.from(actual), Buffer.from(state))) {
          response.writeHead(400).end('Некорректный запрос.');
          return;
        }
        clearTimeout(timeout);
        if (!url.searchParams.get('code')) {
          response.writeHead(400).end('Разрешение не получено.');
          reject(new Error('Google Calendar не предоставил доступ.'));
          return;
        }
        response.end('Разрешение получено. Можно закрыть вкладку и вернуться в терминал.');
        resolve(url.searchParams.get('code'));
      });
    });
    const response = await fetch(TOKEN_URL, {
      method: 'POST', redirect: 'error', signal: AbortSignal.timeout(10_000),
      body: new URLSearchParams({
        client_id: installed.client_id, client_secret: installed.client_secret,
        code, code_verifier: verifier, redirect_uri: callback, grant_type: 'authorization_code',
      }),
    });
    if (!response.ok) throw new Error(`Google OAuth вернул ошибку ${response.status}.`);
    const { refresh_token } = await response.json();
    if (!refresh_token) throw new Error('Google не выдал refresh token. Проверь разрешение и повтори команду.');
    await writeFile(output, JSON.stringify({
      GOOGLE_CALENDAR_ID: calendarId, GOOGLE_CLIENT_ID: installed.client_id,
      GOOGLE_CLIENT_SECRET: installed.client_secret, GOOGLE_REFRESH_TOKEN: refresh_token,
    }, null, 2) + '\n', { flag: 'wx', mode: 0o600 });
    console.log('Данные подключения сохранены в ' + output);
  } finally {
    server.close();
  }
}

const [clientFile, output, calendarId] = process.argv.slice(2);
if (!clientFile || !output || !calendarId || calendarId === 'primary') {
  console.error('Укажи путь к JSON клиента, новый файл для данных подключения и ID календаря из его настроек.');
  process.exitCode = 1;
} else {
  try { await authorize(clientFile, output, calendarId); }
  catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
