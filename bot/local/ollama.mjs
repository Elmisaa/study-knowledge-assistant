import { request as httpRequest } from 'node:http';
import { Readable } from 'node:stream';
import { UserError } from '../src/media.mjs';

export const LOCAL_MODEL = 'qwen3:4b';
const OLLAMA_CHAT = 'http://127.0.0.1:11434/api/chat';

function loopbackRequest(url, options) {
  return new Promise((resolve, reject) => {
    const { method, headers, signal, body } = options;
    const request = httpRequest(url, { method, headers, signal, agent: false }, (response) => {
      if (response.statusCode !== 200) {
        response.resume();
        resolve(new Response(null, { status: response.statusCode }));
        return;
      }
      resolve(new Response(Readable.toWeb(response), { status: 200 }));
    });
    request.on('error', reject);
    request.end(body);
  });
}

export function localModel(request = loopbackRequest) {
  return {
    async run(id, input) {
      if (id !== LOCAL_MODEL) throw new Error('Разрешена только локальная модель ' + LOCAL_MODEL + '.');
      let response;
      try {
        response = await request(OLLAMA_CHAT, {
          method: 'POST',
          redirect: 'error',
          signal: AbortSignal.timeout(180_000),
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            model: LOCAL_MODEL,
            messages: input.messages,
            stream: false,
            think: false,
            format: input.response_format.json_schema.schema,
            options: { temperature: input.temperature, num_predict: input.max_completion_tokens, num_ctx: 8192 },
          }),
        });
      } catch (error) {
        const hint = ['TimeoutError', 'AbortError'].includes(error.name)
          ? 'Ollama не успела ответить за 3 минуты.'
          : 'Не удалось подключиться к Ollama на 127.0.0.1:11434. Запусти её локальный сервер.';
        throw new UserError(hint);
      }
      if (response.status === 404) throw new UserError('Модель не скачана. Выполни ollama pull ' + LOCAL_MODEL + '.');
      if (!response.ok) throw new UserError('Локальная модель вернула ошибку HTTP ' + response.status + '.');
      const result = await response.json();
      if (result.remote_host || result.remote_model) throw new UserError('Нужна локальная копия ' + LOCAL_MODEL + '.');
      return { response: result.message?.content };
    },
  };
}
