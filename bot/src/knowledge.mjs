import { textLimit } from './assistant.mjs';
import { nextDate } from './planning.mjs';

export function tokenize(text) {
  const words = text.toLowerCase().replaceAll('ё', 'е').match(/[\p{L}\p{N}]+/gu) ?? [];
  const stopWords = new Set(['что', 'как', 'где', 'кто', 'когда', 'это', 'мои', 'моих', 'найди', 'заметка', 'заметках', 'расскажи', 'какие', 'какой', 'такое', 'было', 'есть', 'для', 'про']);
  return [...new Set(words.filter((word) => word.length >= 3 && !stopWords.has(word)))];
}

export function matchCount(text, terms) {
  const words = tokenize(text);
  return terms.filter((term) => words.some((word) => word === term
    || (term.length >= 5 && word.length >= 5 && word.slice(0, 5) === term.slice(0, 5)))).length;
}

export function relevantPassages(files, question) {
  const terms = tokenize(question).slice(0, 14);
  const hits = [];
  for (const { path, text } of files) {
    const nameHits = matchCount(path, terms);
    for (const paragraph of text.split(/\r?\n\s*\r?\n/).filter(Boolean)) {
      for (let offset = 0; offset < paragraph.length; offset += 700) {
        const excerpt = paragraph.slice(offset, offset + 880).trim();
        const matches = matchCount(excerpt, terms);
        if (matches || nameHits) hits.push({ path, excerpt, score: matches * 3 + nameHits });
      }
    }
  }
  return hits.sort((first, second) => second.score - first.score).slice(0, 4);
}

export function markdownRecords(draftId, actions) {
  return actions.map((action, index) => {
    const key = `${draftId}-${index + 1}`;
    const task = action.kind === 'task';
    const slug = action.title.toLowerCase().match(/[\p{L}\p{N}]+/gu)?.join('-').slice(0, 64) || 'запись';
    const title = action.title.replace(/[<>\[\]\\]/g, '');
    const content = task
      ? `# ${title}\n\n- [ ] ${title}${action.due ? ` 📅 ${action.due}` : ''}${action.time ? ` 🕒 ${action.time}` : ''}\n${action.body ? `\n${action.body}\n` : ''}`
      : `# ${title}\n\n${action.body}\n`;
    return { path: `${task ? 'Задачи' : 'Заметки'}/${key}-${slug}.md`, content };
  });
}

export function openTasks(files, period, dates) {
  const day = { today: dates.today, tomorrow: nextDate(dates.today), date: dates.selected }[period];
  return files.flatMap(({ text }) => text.split(/\r?\n/).flatMap((line) => {
    const match = /^\s*- \[ \] (.+?)(?:\s+📅 (\d{4}-\d{2}-\d{2})(?:\s+🕒 (\d{2}:\d{2}))?)?\s*$/.exec(line);
    if (!match) return [];
    const [, title, due, time] = match;
    if (period === 'week' && (!due || due < dates.today || due > dates.endOfWeek)) return [];
    if (period === 'overdue' && (!due || due >= dates.today)) return [];
    if (day && due !== day) return [];
    return [{ title: textLimit(title, 110), due, time }];
  })).sort((first, second) => (first.due || '9999').localeCompare(second.due || '9999')
    || (first.time || '').localeCompare(second.time || ''));
}

export function taskLine({ title, due, time }) {
  return `— ${title}${due ? ` (${due}${time ? ' ' + time : ''})` : ''}`;
}

export function formatDraft(actions) {
  return actions.map((action, index) => {
    const type = action.kind === 'task' ? 'задача' : 'заметка';
    const date = [action.due, action.time].filter(Boolean).join(' ');
    return `${index + 1}. ${type}: ${action.title}${date ? ` — ${date}` : ''}${action.body ? `\n${action.body}` : ''}`;
  }).join('\n\n');
}
