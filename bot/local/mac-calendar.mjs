import { execFile } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { UserError } from '../src/media.mjs';

const helper = fileURLToPath(new URL('./mac-calendar/.build/StudyCalendar.app/Contents/MacOS/study-calendar', import.meta.url));

async function run(request) {
  if (process.platform !== 'darwin') throw new UserError('Календарь macOS доступен только на Mac.');
  return new Promise((resolve, reject) => {
    const child = execFile(helper, [], { timeout: 90_000, maxBuffer: 128 * 1024 }, (error, stdout, stderr) => {
      if (error) {
        reject(new UserError(error.code === 'ENOENT'
          ? 'Сначала собери календарный модуль командой sh bot/local/mac-calendar/build.sh.'
          : stderr.trim() || 'Календарь macOS недоступен.'));
      } else {
        try { resolve(JSON.parse(stdout)); }
        catch { reject(new UserError('Календарь macOS вернул некорректный ответ.')); }
      }
    });
    child.stdin.on('error', () => {});
    child.stdin.end(JSON.stringify(request));
  });
}

export function macCalendars() {
  return run({ command: 'calendars' });
}

export function macCalendar(calendarId, request = run) {
  async function modify(command, key, action) {
    const { date, endDate, start, end, timeZone } = action.calendar;
    const result = await request({
      command, calendarId, key, title: action.title, date, endDate, start, end, timeZone,
      reminder: action.kind === 'reminder', repeatDays: action.repeatDays, source: action.source,
    });
    if (!['saved', 'exists'].includes(result.status)) throw new UserError('Календарь macOS не подтвердил сохранение.');
  }
  return {
    label: 'Календарь macOS',
    target: `mac:${calendarId}`,
    save: (key, action) => modify('save', key, action),
    move: (action, key) => modify('move', key, action),
    list(range, limit) {
      return request({ command: 'list', calendarId, limit, ...range });
    },
  };
}
