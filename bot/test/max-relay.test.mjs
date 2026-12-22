import assert from 'node:assert/strict';
import test from 'node:test';
import { maxRelay } from '../../netlify/functions/max-relay.mjs';
import { maxMessenger } from '../src/max.mjs';
import { MAX_IMAGE_BYTES } from '../src/media.mjs';

const relayEnv = { MAX_RELAY_SECRET: 'test-relay-secret', MAX_TOKEN: 'test-max-token', MAX_CA_PEM: 'test-ca' };
const request = (payload, token = relayEnv.MAX_RELAY_SECRET) => new Request('https://relay.example/api/max-relay', {
  method: 'POST',
  headers: { Authorization: `Bearer ${token}` },
  body: JSON.stringify(payload),
});

test('шлюз отдаёт фото MAX в пределах лимита без передачи токена CDN', async () => {
  const upstream = async (url, options, limit) => {
    assert.equal(url.href, 'https://photo.okcdn.ru/test.png');
    assert.equal(options.headers?.Authorization, undefined);
    assert.equal(limit, MAX_IMAGE_BYTES);
    return new Response(Uint8Array.of(137, 80, 78, 71, 13, 10, 26, 10));
  };
  const adapter = maxMessenger({
    MAX_RELAY_URL: 'https://relay.example/api/max-relay', MAX_RELAY_SECRET: relayEnv.MAX_RELAY_SECRET,
  }, (url, options) => maxRelay(new Request(url, options), relayEnv, upstream));
  assert.equal(await adapter.image('https://photo.okcdn.ru/test.png'), 'data:image/png;base64,iVBORw0KGgo=');
  await assert.rejects(adapter.image('https://example.org/test.png'), /Не удалось получить фото/);
});

test('Worker общается с MAX через шлюз, который передаёт токен только Bot API', async () => {
  const calls = [];
  const upstream = async (url, options) => {
    calls.push({ url, options });
    assert.ok(options.ca.includes('test-ca'));
    if (url.hostname === 'platform-api2.max.ru') return Response.json({ success: true });
    return new Response(new Uint8Array([79, 103, 103, 83]));
  };
  const adapter = maxMessenger({
    MAX_RELAY_URL: 'https://relay.example/api/max-relay',
    MAX_RELAY_SECRET: relayEnv.MAX_RELAY_SECRET,
  }, (url, options) => maxRelay(new Request(url, options), relayEnv, upstream));

  await adapter.send('202', 'Черновик', [{ text: 'Сохранить', data: 'save:max-test' }]);
  await adapter.acknowledge('callback-1');
  assert.equal(await adapter.audio({ url: 'https://audio.okcdn.ru/voice' }), 'T2dnUw==');
  assert.deepEqual(calls.map(({ url }) => url.pathname), ['/messages', '/answers', '/voice']);
  assert.equal(calls[0].url.searchParams.get('user_id'), '202');
  assert.equal(calls[0].options.headers.Authorization, 'test-max-token');
  assert.equal(calls[1].options.headers.Authorization, 'test-max-token');
  assert.equal(calls[2].options.headers?.Authorization, undefined);
});

test('шлюз отклоняет чужой секрет, произвольный метод и сторонний редирект', async () => {
  let calls = 0;
  const upstream = async () => {
    calls += 1;
    return new Response(null, { status: 302, headers: { Location: 'https://example.org/' } });
  };
  assert.equal((await maxRelay(request({ operation: 'audio' }, 'wrong'), relayEnv, upstream)).status, 403);
  assert.equal((await maxRelay(request({ operation: 'subscriptions' }), relayEnv, upstream)).status, 400);
  assert.equal((await maxRelay(request({ operation: 'audio', url: 'https://example.org/' }), relayEnv, upstream)).status, 400);
  assert.equal(calls, 0);
  assert.equal((await maxRelay(request({ operation: 'audio', url: 'https://audio.okcdn.ru/voice' }), relayEnv, upstream)).status, 502);
  assert.equal(calls, 1);
});
