import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdir, mkdtemp, readFile, readdir, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { LOCAL_MODEL, localModel } from '../local/ollama.mjs';
import { localVault } from '../local/vault.mjs';

const simpleNote = { kind: 'note', title: 'Черновик', body: 'Локальная запись', due: null };

async function folder(t) {
  const path = await mkdtemp(join(tmpdir(), 'local-assistant-test-'));
  t.after(() => rm(path, { recursive: true, force: true }));
  return path;
}

test('локальное хранилище исключает ссылки наружу и отказывается писать через них', async (t) => {
  const root = await folder(t);
  const outside = await folder(t);
  await mkdir(join(root, '.obsidian'));
  await writeFile(join(root, '.obsidian', 'hidden.md'), 'скрытая настройка');
  await writeFile(join(outside, 'secret.md'), 'личные данные вне хранилища');
  await writeFile(join(root, 'Обычная заметка.md'), 'поиск по этой заметке');
  await symlink(join(outside, 'secret.md'), join(root, 'Ссылка.md'));
  await symlink(outside, join(root, 'Заметки'));

  const vault = await localVault(root);
  assert.deepEqual((await vault.list()).files.map(({ path }) => path), ['Обычная заметка.md']);
  await assert.rejects(() => vault.save([
    { kind: 'task', title: 'Временная задача', due: null, body: '' },
    simpleNote,
  ]), /внутри хранилища/);
  assert.deepEqual(await readdir(join(root, 'Задачи')), []);
  assert.deepEqual(await readdir(outside), ['secret.md']);
});

test('Ollama получает только loopback-запрос и отображает ошибку отсутствующей модели', async () => {
  let calls = 0;
  const ai = localModel(async (url, options) => {
    calls += 1;
    assert.equal(url, 'http://127.0.0.1:11434/api/chat');
    assert.equal(options.redirect, 'error');
    assert.equal(JSON.parse(options.body).model, LOCAL_MODEL);
    return new Response(null, { status: 404 });
  });
  const input = { messages: [], response_format: { json_schema: { schema: {} } } };
  await assert.rejects(() => ai.run('alias:cloud', input), /только локальная модель/);
  assert.equal(calls, 0);
  await assert.rejects(() => ai.run(LOCAL_MODEL, input), /ollama pull qwen3:4b/);
  assert.equal(calls, 1);
});

test('локальный CLI отвечает по заметке, отменяет и сохраняет после подтверждения', async (t) => {
  const root = await folder(t);
  await writeFile(join(root, 'Защита.md'), 'На защите сначала покажи демонстрацию.');
  const stub = [
    "import http from 'node:http';",
    "import { EventEmitter } from 'node:events';",
    "import { syncBuiltinESMExports } from 'node:module';",
    "import { Readable } from 'node:stream';",
    "http.request = (url, options, response) => {",
    "  if (url !== 'http://127.0.0.1:11434/api/chat' || options.agent !== false) throw new Error('remote request');",
    "  const socket = new EventEmitter();",
    "  socket.end = (body) => {",
    "  const request = JSON.parse(body);",
    "  if (!request.format || request.model !== 'qwen3:4b' || request.think !== false) throw new Error('invalid request');",
    "  const data = JSON.parse(request.messages[1].content);",
    "  let output;",
    "  if (data.question) {",
    "    if (!data.excerpts.some((entry) => entry.path === 'Защита.md')) throw new Error('missing source');",
    "    output = { answer: 'Покажи демонстрацию.', sources: [1] };",
    "  } else if (data.text.includes('записано')) {",
    "    output = { mode: 'question', query: 'защита', period: 'all', actions: [] };",
    "  } else {",
    "    output = { mode: 'actions', query: '', period: 'all', actions: [{ kind: 'task', title: 'Слайды', body: '', due: '2026-12-28' }] };",
    "  }",
    "  const stream = Readable.from([Buffer.from(JSON.stringify({ message: { content: JSON.stringify(output) } }))]);",
    "  stream.statusCode = 200;",
    "  response(stream);",
    "  };",
    "  return socket;",
    "};",
    "syncBuiltinESMExports();",
  ].join('\n');
  const cli = new URL('../local/cli.mjs', import.meta.url);
  const child = spawn(process.execPath, ['--import', 'data:text/javascript,' + encodeURIComponent(stub),
    cli.pathname, '--vault', root], { stdio: ['pipe', 'pipe', 'pipe'] });
  let output = '';
  let errors = '';
  child.stdout.setEncoding('utf8').on('data', (text) => { output += text; });
  child.stderr.setEncoding('utf8').on('data', (text) => { errors += text; });
  child.stdin.end('Что записано о защите?\nСоздай задачу\nнет\nСоздай задачу\nда\n/tasks\n/exit\n');
  const [status] = await once(child, 'close');
  assert.equal(status, 0, errors);
  assert.equal(errors, '');
  assert.match(output, /Покажи демонстрацию\.\n\nИсточники\nЗащита\.md/);
  assert.match(output, /Отменено/);
  assert.match(output, /Открытые задачи\n— Слайды \(2026-12-28\)/);
  const tasks = await readdir(join(root, 'Задачи'));
  assert.equal(tasks.length, 1);
  assert.match(await readFile(join(root, 'Задачи', tasks[0]), 'utf8'), /- \[ \] Слайды 📅 2026-12-28/);
});
