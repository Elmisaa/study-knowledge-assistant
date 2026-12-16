const MAX_AUDIO_BYTES = 1536 * 1024;
const MAX_AUDIO_SECONDS = 120;

export class UserError extends Error {}

export function telegram(env, request = fetch) {
  const api = `https://api.telegram.org/bot${env.TELEGRAM_TOKEN}`;

  async function call(method, payload) {
    const response = await request(`${api}/${method}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    });
    const data = await response.json();
    if (!response.ok || !data.ok) throw new Error(`Telegram ${method}: ${response.status}`);
    return data.result;
  }

  return {
    send(chatId, text, buttons) {
      return call('sendMessage', {
        chat_id: chatId,
        text,
        link_preview_options: { is_disabled: true },
        ...(buttons ? { reply_markup: { inline_keyboard: [buttons] } } : {}),
      });
    },
    acknowledge(callbackId) {
      return call('answerCallbackQuery', { callback_query_id: callbackId });
    },
    async audio(voice) {
      if (voice.duration > MAX_AUDIO_SECONDS || voice.file_size > MAX_AUDIO_BYTES) {
        throw new UserError('Пришли голосовое до двух минут и до 1,5 МБ или отправь текст.');
      }
      const file = await call('getFile', { file_id: voice.file_id });
      if (!file.file_path) throw new Error('Telegram не вернул путь к аудио');
      if (file.file_size > MAX_AUDIO_BYTES) {
        throw new UserError('Голосовое больше 1,5 МБ. Пришли сообщение короче или отправь текст.');
      }
      const response = await request(`https://api.telegram.org/file/bot${env.TELEGRAM_TOKEN}/${file.file_path}`);
      if (!response.ok) throw new Error(`Telegram voice: ${response.status}`);
      const bytes = await response.arrayBuffer();
      if (bytes.byteLength > MAX_AUDIO_BYTES) throw new UserError('Голосовое больше 1,5 МБ.');
      return new Uint8Array(bytes).toBase64();
    },
  };
}
