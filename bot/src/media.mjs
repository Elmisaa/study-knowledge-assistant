export const MAX_AUDIO_BYTES = 1536 * 1024;
export const MAX_AUDIO_SECONDS = 120;
export const MAX_IMAGE_BYTES = 2 * 1024 * 1024;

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
  return base64(await readBytes(response, checkVoiceSize));
}

export async function readImage(response) {
  const checkSize = (size) => {
    if (size > MAX_IMAGE_BYTES) throw new UserError('Фото больше 2 МБ. Пришли уменьшенную копию.');
  };
  if (response.status === 413) checkSize(Infinity);
  if (!response.ok || !response.body) throw new UserError('Не удалось получить фото из MAX. Пришли его ещё раз.');
  const bytes = await readBytes(response, checkSize);
  const startsWith = (signature, offset = 0) => signature.every((byte, i) => bytes[offset + i] === byte);
  let type;
  if (startsWith([255, 216, 255])) type = 'jpeg';
  else if (startsWith([137, 80, 78, 71, 13, 10, 26, 10])) type = 'png';
  else if (startsWith([82, 73, 70, 70]) && startsWith([87, 69, 66, 80], 8)) type = 'webp';
  if (!type) throw new UserError('Пришли изображение в формате JPEG, PNG или WebP.');
  return `data:image/${type};base64,${base64(bytes)}`;
}

async function readBytes(response, checkSize) {
  const stream = response.body.getReader();
  const chunks = [];
  let length = 0;
  try {
    checkSize(Number(response.headers.get('Content-Length')));
    for (;;) {
      const { value, done } = await stream.read();
      if (done) break;
      length += value.byteLength;
      checkSize(length);
      chunks.push(value);
    }
  } catch (error) {
    await stream.cancel().catch(() => {});
    throw error;
  } finally {
    stream.releaseLock();
  }
  const bytes = new Uint8Array(length);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return bytes;
}

function base64(bytes) {
  if (typeof bytes.toBase64 === 'function') return bytes.toBase64();
  let binary = '';
  for (let start = 0; start < bytes.length; start += 8192) {
    binary += String.fromCharCode(...bytes.subarray(start, start + 8192));
  }
  return btoa(binary);
}
