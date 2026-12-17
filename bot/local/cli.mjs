import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { cp, mkdtemp, readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { createInterface } from 'node:readline';
import { stdin, stdout } from 'node:process';
import { fileURLToPath } from 'node:url';
import { parseArgs, promisify } from 'node:util';
import { answer, calendar, interpret, textLimit } from '../src/assistant.mjs';
import { googleCalendar } from '../src/google-calendar.mjs';
import { formatDraft, openTasks, relevantPassages, taskLine } from '../src/knowledge.mjs';
import { UserError } from '../src/media.mjs';
import {
  agendaRange, calendarConflicts, calendarDraft, calendarReceipt, formatAgenda, planningCommand,
  prepareMove, publishEvents, scheduleActions,
} from '../src/planning.mjs';
import { macCalendar, macCalendars } from './mac-calendar.mjs';
import { LOCAL_MODEL, localModel } from './ollama.mjs';
import { localVault } from './vault.mjs';

const help = 'Введи запрос. /tasks показывает задачи, /tasks overdue — просроченные, /calendar week — события до воскресенья, /exit закрывает ассистента.';
const limitNote = '\nПропущены заметки размером более 512 КиБ.';
const runFile = promisify(execFile);
const options = {
  demo: { type: 'boolean' },
  vault: { type: 'string' },
  audio: { type: 'string' },
  'whisper-model': { type: 'string' },
  python: { type: 'string', default: 'python3' },
  'list-mac-calendars': { type: 'boolean' },
  'mac-calendar': { type: 'string' },
  'google-calendar': { type: 'string' },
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
  const rows = tasks.map(taskLine);
  console.log((rows.length ? 'Открытые задачи\n' + rows.join('\n') : 'Открытые задачи не найдены.') + (limited ? limitNote : ''));
}

async function deliverCalendar(vault, id, actions, provider) {
  const result = await publishEvents(id, actions, provider);
  if (!result.pending.length) await vault.finishCalendar(id);
  const receipt = calendarReceipt(result, 'Сохранено · ' + provider.label).trim();
  return receipt + (result.pending.length ? '\nПосле проверки подключения введи /calendar retry.' : '');
}

async function handle(input, vault, env, ask, provider, conversation) {
  const timeZone = env.TIME_ZONE;
  const dates = calendar(timeZone);
  if (input === '/calendar retry') {
    if (!provider) throw new UserError('Сначала подключи календарь, указанный при подтверждении.');
    const records = (await vault.pendingCalendar()).filter(({ actions }) =>
      actions.every((action) => action.calendar?.target === provider.target));
    if (!records.length) console.log('Для подключённого календаря нет записей, ожидающих повтора.');
    for (const { id, actions } of records) console.log(await deliverCalendar(vault, id, actions, provider));
    return;
  }
  const command = planningCommand(input);
  if (command?.command === 'tasks') return showTasks(vault, command.period, { ...dates, selected: command.date });
  if (command?.command === 'calendar') {
    console.log(await formatAgenda(provider, agendaRange(command.period, dates, command.date, timeZone)));
    return;
  }
  const text = textLimit(input, 2500);
  const previous = conversation.until > Date.now() ? conversation.input : '';
  const intent = await interpret(env, text, dates.today, previous);
  conversation.input = intent.mode === 'clarify' ? textLimit([previous, text].filter(Boolean).join('\n'), 2500) : '';
  conversation.until = Date.now() + 600_000;
  if (intent.mode === 'tasks') return showTasks(vault, intent.period, { ...dates, selected: intent.date });
  if (intent.mode === 'agenda') {
    console.log(await formatAgenda(provider, agendaRange(intent.period, dates, intent.date, timeZone)));
  } else if (intent.mode === 'actions' || intent.mode === 'move') {
    const actions = intent.mode === 'move' ? [await prepareMove(intent, provider, dates.today, timeZone)]
      : scheduleActions(intent.actions, provider, timeZone);
    const localRecords = actions.filter((action) => !action.calendar);
    const calendarRecords = actions.filter((action) => action.calendar);
    console.log('\nПроверь перед сохранением\n\n' + formatDraft(localRecords)
      + calendarDraft(calendarRecords, provider) + await calendarConflicts(calendarRecords, provider));
    const choice = await ask('\nСохранить? [да/нет] ');
    if (!/^(да|д|y|yes)$/i.test(choice ?? '')) {
      console.log('Отменено.');
      return;
    }
    const id = randomUUID();
    const paths = await vault.save(localRecords, id, calendarRecords);
    if (paths.length) console.log('Сохранено в Obsidian\n' + paths.join('\n'));
    if (calendarRecords.length) console.log(await deliverCalendar(vault, id, calendarRecords, provider));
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
      'Для голосового файла добавь --audio ФАЙЛ --whisper-model ПАПКА [--python ПУТЬ].\n' +
      'Календарь подключается параметром --mac-calendar ID или --google-calendar ФАЙЛ.\n' +
      'Для выбора локального календаря используй --list-mac-calendars.');
    return;
  }
  if (values['list-mac-calendars']) {
    const calendars = await macCalendars();
    console.log(calendars.length ? calendars.map(({ id, title }) => `${id}\t${title}`).join('\n')
      : 'Создай календарь в разделе «На моём Mac», затем повтори команду.');
    return;
  }
  if (Boolean(values.demo) === Boolean(values.vault)) throw new UserError('Укажи --demo или --vault ПАПКА.');
  if (values['mac-calendar'] && values['google-calendar']) throw new UserError('Подключи один календарь для текущего запуска.');
  let provider;
  if (values['mac-calendar']) provider = macCalendar(values['mac-calendar']);
  if (values['google-calendar']) {
    provider = googleCalendar(JSON.parse(await readFile(values['google-calendar'], 'utf8')));
    if (!provider) throw new UserError('Файл Google Calendar не содержит ID календаря и данных OAuth.');
  }
  let directory = values.vault;
  if (values.demo) {
    directory = await mkdtemp(join(tmpdir(), 'study-assistant-vault-'));
    await cp(fileURLToPath(new URL('../../demo-vault/vault/', import.meta.url)), directory, { recursive: true });
  }
  const vault = await localVault(directory);
  const env = { TEXT_MODEL: LOCAL_MODEL, TIME_ZONE: Intl.DateTimeFormat().resolvedOptions().timeZone, AI: localModel() };
  const terminal = createInterface({ input: stdin, output: stdout });
  const lines = terminal[Symbol.asyncIterator]();
  const conversation = {};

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
      await handle(transcript, vault, env, ask, provider, conversation);
      if (!conversation.input) return;
    }
    console.log(help);
    for (;;) {
      const input = await ask('\nТы: ');
      if (input === null || input === '/exit') break;
      if (!input) continue;
      try {
        if (input === '/help') console.log(help);
        else await handle(input, vault, env, ask, provider, conversation);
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
