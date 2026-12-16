import { checkVoiceDuration, checkVoiceSize, readVoice } from './media.mjs';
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
        ...(buttons ? { reply_markup: { inline_keyboard: [buttons.map((button) => ({ text: button.text, callback_data: button.data }))] } } : {}),
      });
    },
    acknowledge(callbackId) {
      return call('answerCallbackQuery', { callback_query_id: callbackId });
    },
    async audio(voice) {
      checkVoiceDuration(voice.duration);
      checkVoiceSize(voice.file_size);
      const file = await call('getFile', { file_id: voice.file_id });
      if (!file.file_path) throw new Error('Telegram не вернул путь к аудио');
      checkVoiceSize(file.file_size);
      const response = await request(`https://api.telegram.org/file/bot${env.TELEGRAM_TOKEN}/${file.file_path}`);
      return readVoice(response);
    },
  };
}
