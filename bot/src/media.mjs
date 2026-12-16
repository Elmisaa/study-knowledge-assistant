export const MAX_AUDIO_BYTES = 1536 * 1024;
export const MAX_AUDIO_SECONDS = 120;

export class UserError extends Error {}

export function checkVoiceSize(size) {
  if (size > MAX_AUDIO_BYTES) {
    throw new UserError('Голосовое больше 1,5 МБ. Пришли сообщение короче или отправь текст.');
  }
}

export function checkVoiceDuration(seconds) {
  if (seconds > MAX_AUDIO_SECONDS) {
    throw new UserError('Пришли голосовое до двух минут или отправь текст.');
  }
}

export async function readVoice(response) {
  if (response.status === 413) checkVoiceSize(Infinity);
  if (!response.ok || !response.body) throw new Error(`Audio download: ${response.status}`);
  const stream = response.body.getReader();
  const chunks = [];
  let length = 0;
  try {
    checkVoiceSize(Number(response.headers.get('Content-Length')));
    for (;;) {
      const { value, done } = await stream.read();
      if (done) break;
      length += value.byteLength;
      checkVoiceSize(length);
      chunks.push(value);
    }
  } catch (error) {
    await stream.cancel().catch(() => {});
    throw error;
  } finally {
    stream.releaseLock();
  }
  const audio = new Uint8Array(length);
  let offset = 0;
  for (const chunk of chunks) {
    audio.set(chunk, offset);
    offset += chunk.byteLength;
  }
  if (typeof audio.toBase64 === 'function') return audio.toBase64();
  let binary = '';
  for (let start = 0; start < audio.length; start += 8192) {
    binary += String.fromCharCode(...audio.subarray(start, start + 8192));
  }
  return btoa(binary);
}
