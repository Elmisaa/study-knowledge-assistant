import { execFile } from 'node:child_process';
import { cp, mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { createInterface } from 'node:readline';
import { stdin, stdout } from 'node:process';
import { fileURLToPath } from 'node:url';
import { parseArgs, promisify } from 'node:util';
import { answer, calendar, interpret, textLimit } from '../src/assistant.mjs';
import { formatDraft, openTasks, relevantPassages } from '../src/knowledge.mjs';
import { UserError } from '../src/media.mjs';
import { LOCAL_MODEL, localModel } from './ollama.mjs';
import { localVault } from './vault.mjs';

const help = 'Введи запрос, /tasks для списка задач или /exit для выхода.';
const limitNote = '\nПропущены заметки размером более 512 КиБ.';
const runFile = promisify(execFile);
const options = {
  demo: { type: 'boolean' },
  vault: { type: 'string' },
  audio: { type: 'string' },
  'whisper-model': { type: 'string' },
  python: { type: 'string', default: 'python3' },
  help: { type: 'boolean' },
};

async function voice(options) {
  if (!options['whisper-model']) throw new UserError('Для аудио укажи --whisper-model с локальными весами.');
  const script = fileURLToPath(new URL('./whisper.py', import.meta.url));
  const args = [script, '--model', resolve(options['whisper-model']), '--audio', resolve(options.audio)];
  try {
    const { stdout: transcript } = await runFile(options.python, args, { timeout: 300_000, maxBuffer: 1024 * 1024 });
    if (!transcript.trim()) throw new UserError('Речь не распознана. Попробуй другую запись.');
    return textLimit(transcript.trim(), 2500);
  } catch (error) {
    if (error instanceof UserError) throw error;
    const detail = error.stderr?.trim().split('\n').at(-1);
    throw new UserError('Локальный Whisper не расшифровал файл.' + (detail ? ' ' + detail : ' Проверь Python и путь к весам.'));
  }
}

async function showTasks(vault, period, dates) {
  const { files, limited } = await vault.list({ tasksOnly: true });
  const tasks = openTasks(files, period, dates);
  const rows = tasks.map(({ title, due }) => '— ' + title + (due ? ' (' + due + ')' : ''));
  console.log((rows.length ? 'Открытые задачи\n' + rows.join('\n') : 'Открытые задачи не найдены.') + (limited ? limitNote : ''));
}

async function handle(input, vault, env, ask) {
  const dates = calendar(env.TIME_ZONE);
  if (input === '/tasks') return showTasks(vault, 'all', dates);
  const text = textLimit(input, 2500);
  const intent = await interpret(env, text, dates.today);
  if (intent.mode === 'tasks') return showTasks(vault, intent.period, dates);
  if (intent.mode === 'actions') {
    console.log('\nПроверь перед сохранением\n\n' + formatDraft(intent.actions));
    const choice = await ask('\nСохранить? [да/нет] ');
    if (!/^(да|д|y|yes)$/i.test(choice ?? '')) {
      console.log('Отменено.');
      return;
    }
    console.log('Сохранено в Obsidian\n' + (await vault.save(intent.actions)).join('\n'));
  } else if (intent.mode === 'question') {
    const { files, limited } = await vault.list();
    const passages = relevantPassages(files, intent.query || text);
    const result = passages.length ? await answer(env, text, passages) : null;
    console.log((result ? result.text + '\n\nИсточники\n' + result.paths.join('\n')
      : 'В заметках пока недостаточно сведений для ответа.') + (limited ? limitNote : ''));
  } else {
    console.log(intent.query || 'Уточни, пожалуйста, что нужно сделать.');
  }
}

async function main() {
  const { values } = parseArgs({ options });
  if (values.help) {
    console.log('npm run local -- (--demo | --vault ПАПКА)\n' +
      'Для голосового файла добавь --audio ФАЙЛ --whisper-model ПАПКА [--python ПУТЬ].');
    return;
  }
  if (Boolean(values.demo) === Boolean(values.vault)) throw new UserError('Укажи --demo или --vault ПАПКА.');
  let directory = values.vault;
  if (values.demo) {
    directory = await mkdtemp(join(tmpdir(), 'study-assistant-vault-'));
    await cp(fileURLToPath(new URL('../../demo-vault/vault/', import.meta.url)), directory, { recursive: true });
  }
  const vault = await localVault(directory);
  const env = { TEXT_MODEL: LOCAL_MODEL, TIME_ZONE: Intl.DateTimeFormat().resolvedOptions().timeZone, AI: localModel() };
  const terminal = createInterface({ input: stdin, output: stdout });
  const lines = terminal[Symbol.asyncIterator]();

  async function ask(label) {
    stdout.write(label);
    const { value, done } = await lines.next();
    return done ? null : value.trim();
  }

  console.log('Локальное хранилище Obsidian\n' + vault.root + '\nМодель ' + LOCAL_MODEL + '\n');
  try {
    if (values.audio) {
      const transcript = await voice(values);
      console.log('Расшифровка\n' + transcript + '\n');
      await handle(transcript, vault, env, ask);
      return;
    }
    console.log(help);
    for (;;) {
      const input = await ask('\nТы: ');
      if (input === null || input === '/exit') break;
      if (!input) continue;
      try {
        if (input === '/help') console.log(help);
        else await handle(input, vault, env, ask);
      } catch (error) {
        console.error(error.message);
      }
    }
  } finally {
    terminal.close();
  }
}

main().catch((error) => {
  console.error(error.message);
  process.exitCode = 1;
});
