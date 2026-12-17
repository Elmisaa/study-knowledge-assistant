import { randomUUID } from 'node:crypto';
import { constants } from 'node:fs';
import { link, lstat, mkdir, open, opendir, realpath, stat, unlink } from 'node:fs/promises';
import { join, relative, sep } from 'node:path';
import { markdownRecords } from '../src/knowledge.mjs';
import { UserError } from '../src/media.mjs';

const MAX_NOTE_BYTES = 512 * 1024;

export async function localVault(directory) {
  const root = await realpath(directory);
  if (!(await stat(root)).isDirectory()) throw new UserError('Укажи папку хранилища Obsidian.');

  async function list({ tasksOnly = false } = {}) {
    const files = [];
    let limited = false;

    async function scan(folder) {
      const entries = await opendir(folder);
      for await (const entry of entries) {
        if (entry.name.startsWith('.') || entry.isSymbolicLink()) continue;
        const path = join(folder, entry.name);
        if (entry.isDirectory()) {
          if (folder !== root || entry.name !== 'Задачи' || tasksOnly) await scan(path);
        } else if (entry.isFile() && /\.md$/i.test(entry.name)) {
          const handle = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW);
          try {
            const details = await handle.stat();
            if (!details.isFile() || details.size > MAX_NOTE_BYTES) {
              limited = true;
              continue;
            }
            const buffer = Buffer.alloc(details.size);
            let bytes = 0;
            while (bytes < buffer.length) {
              const { bytesRead } = await handle.read(buffer, bytes, buffer.length - bytes, bytes);
              if (bytesRead === 0) break;
              bytes += bytesRead;
            }
            files.push({ path: relative(root, path).split(sep).join('/'), text: buffer.toString('utf8', 0, bytes) });
          } finally {
            await handle.close();
          }
        }
      }
    }

    const folder = tasksOnly ? join(root, 'Задачи') : root;
    const details = await lstat(folder).catch((error) => {
      if (error.code !== 'ENOENT') throw error;
      return null;
    });
    if (details?.isDirectory()) await scan(folder);
    return { files: files.sort((a, b) => a.path.localeCompare(b.path, 'ru')), limited };
  }

  const journalName = '.assistant-calendar';
  const journal = join(root, journalName);

  async function save(actions, id = randomUUID(), calendarActions = []) {
    const files = markdownRecords(id, actions);
    const entries = calendarActions.length ? [...files, {
      path: `${journalName}/${id}.json`, content: JSON.stringify(calendarActions),
    }] : files;
    const staged = [];
    const committed = [];
    try {
      for (const [index, file] of entries.entries()) {
        const folder = join(root, file.path.split('/')[0]);
        await mkdir(folder).catch((error) => {
          if (error.code !== 'EEXIST') throw error;
        });
        if (!(await lstat(folder)).isDirectory()) {
          throw new UserError('Папка для записи должна находиться внутри хранилища Obsidian.');
        }
        const temporary = join(folder, '.' + id + '-' + index + '.tmp');
        const handle = await open(temporary, 'wx', 0o600);
        staged.push({ temporary, destination: join(root, file.path) });
        try {
          await handle.writeFile(file.content, { encoding: 'utf8' });
        } finally {
          await handle.close();
        }
      }
      for (const { temporary, destination } of staged) {
        await link(temporary, destination);
        committed.push(destination);
      }
      return files.map(({ path }) => path);
    } catch (error) {
      await Promise.allSettled(committed.map((path) => unlink(path)));
      throw error;
    } finally {
      await Promise.allSettled(staged.map(({ temporary }) => unlink(temporary)));
    }
  }

  async function pendingCalendar() {
    const details = await lstat(journal).catch((error) => {
      if (error.code !== 'ENOENT') throw error;
      return null;
    });
    if (!details) return [];
    if (!details.isDirectory()) throw new UserError('Папка повторных записей календаря должна быть внутри хранилища.');
    const records = [];
    const entries = await opendir(journal);
    for await (const entry of entries) {
      if (!entry.isFile() || !/^[a-f0-9-]{36}\.json$/.test(entry.name)) continue;
      const file = await open(join(journal, entry.name), constants.O_RDONLY | constants.O_NOFOLLOW).catch((error) => {
        if (error.code !== 'ENOENT') throw error;
        return null;
      });
      if (!file) continue;
      try {
        if ((await file.stat()).size > 32 * 1024) throw new UserError('Повреждена запись повтора календаря.');
        const actions = JSON.parse(await file.readFile('utf8'));
        if (!Array.isArray(actions) || !actions.length || actions.length > 6) throw new UserError('Повреждена запись повтора календаря.');
        records.push({ id: entry.name.slice(0, -5), actions });
      } finally {
        await file.close();
      }
    }
    return records;
  }

  async function finishCalendar(id) {
    await unlink(join(journal, id + '.json')).catch((error) => {
      if (error.code !== 'ENOENT') throw error;
    });
  }

  return { root, list, save, pendingCalendar, finishCalendar };
}
