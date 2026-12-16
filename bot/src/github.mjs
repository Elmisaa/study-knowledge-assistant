const FILE_LIMIT = 24;
const MAX_NOTE_BYTES = 32 * 1024;
const READ_BATCH = 4;
const encodePath = (path) => path.split('/').map(encodeURIComponent).join('/');

class GitHubError extends Error {
  constructor(status) {
    super(`GitHub API: ${status}`);
    this.status = status;
  }
}

export function tokenize(text) {
  const words = text.toLowerCase().replaceAll('ё', 'е').match(/[\p{L}\p{N}]+/gu) ?? [];
  const stopWords = new Set(['что', 'как', 'где', 'кто', 'когда', 'это', 'мои', 'моих', 'найди', 'заметка', 'заметках', 'расскажи', 'какие', 'какой', 'такое', 'было', 'есть', 'для', 'про']);
  return [...new Set(words.filter((word) => word.length >= 3 && !stopWords.has(word)))];
}

function matchCount(text, terms) {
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

export function vault(env, request = fetch) {
  const repository = env.GITHUB_REPOSITORY;
  if (!/^[\w.-]+\/[\w.-]+$/.test(repository)) throw new Error('Invalid GITHUB_REPOSITORY');
  const branch = env.GITHUB_BRANCH || 'main';
  const folder = env.VAULT_PREFIX || 'vault';
  const base = `https://api.github.com/repos/${repository}`;
  const branchRef = encodePath(branch);
  const headers = {
    Accept: 'application/vnd.github+json',
    Authorization: `Bearer ${env.GITHUB_TOKEN}`,
    'X-GitHub-Api-Version': '2022-11-28',
    'User-Agent': 'study-knowledge-assistant',
  };

  async function api(route, method = 'GET', payload, accept) {
    const response = await request(`${base}${route}`, {
      method,
      headers: {
        ...headers,
        ...(accept ? { Accept: accept } : {}),
        ...(payload ? { 'Content-Type': 'application/json' } : {}),
      },
      body: payload ? JSON.stringify(payload) : undefined,
    });
    if (!response.ok) throw new GitHubError(response.status);
    return accept ? response.text() : response.json();
  }

  async function list({ query = '', tasksOnly = false } = {}) {
    const { tree, truncated } = await api(`/git/trees/${branchRef}?recursive=1`);
    const prefix = tasksOnly ? `${folder}/Задачи/` : `${folder}/`;
    const candidates = tree.filter(({ path, type, mode }) => type === 'blob' && mode !== '120000'
      && path.startsWith(prefix) && /\.md$/i.test(path)
      && path.split('/').every((part) => !part.startsWith('.'))
      && (tasksOnly || !path.startsWith(`${folder}/Задачи/`)));
    const terms = tokenize(query);
    const eligible = candidates.filter((entry) => entry.size <= MAX_NOTE_BYTES);
    eligible.sort((first, second) => matchCount(second.path, terms) - matchCount(first.path, terms)
      || second.path.localeCompare(first.path));
    const files = [];
    for (let index = 0; index < Math.min(eligible.length, FILE_LIMIT); index += READ_BATCH) {
      const entries = eligible.slice(index, Math.min(index + READ_BATCH, FILE_LIMIT));
      const group = await Promise.all(entries.map(async ({ path, sha }) => ({
        path,
        text: await api(`/git/blobs/${sha}`, 'GET', undefined, 'application/vnd.github.raw+json'),
      })));
      files.push(...group);
    }
    return { files, limited: Boolean(truncated || eligible.length > FILE_LIMIT || eligible.length < candidates.length) };
  }

  async function save(draftId, actions) {
    const files = actions.map((action, index) => {
      const key = `${draftId}-${index + 1}`;
      const task = action.kind === 'task';
      const slug = action.title.toLowerCase().match(/[\p{L}\p{N}]+/gu)?.join('-').slice(0, 64) || 'запись';
      const title = action.title.replace(/[<>\[\]\\]/g, '');
      const content = task
        ? `# ${title}\n\n- [ ] ${title}${action.due ? ` 📅 ${action.due}` : ''}\n${action.body ? `\n${action.body}\n` : ''}`
        : `# ${title}\n\n${action.body}\n`;
      return { path: `${folder}/${task ? 'Задачи' : 'Заметки'}/${key}-${slug}.md`, content };
    });

    for (let attempt = 0; attempt < 3; attempt += 1) {
      const { object } = await api(`/git/ref/heads/${branchRef}`);
      const head = await api(`/git/commits/${object.sha}`);
      const { tree, truncated } = await api(`/git/trees/${head.tree.sha}?recursive=1`);
      if (truncated) throw new Error('Неполное дерево GitHub');
      const existing = new Set(tree.map((entry) => entry.path));
      const missing = files.filter((file) => !existing.has(file.path));
      if (!missing.length) return files.map((file) => file.path);

      const nextTree = await api('/git/trees', 'POST', {
        base_tree: head.tree.sha,
        tree: missing.map((file) => ({ ...file, mode: '100644', type: 'blob' })),
      });
      const commit = await api('/git/commits', 'POST', {
        message: `Записи ассистента ${draftId}`,
        tree: nextTree.sha,
        parents: [object.sha],
      });
      try {
        await api(`/git/refs/heads/${branchRef}`, 'PATCH', { sha: commit.sha, force: false });
        return files.map((file) => file.path);
      } catch (error) {
        if (![409, 422].includes(error.status) || attempt === 2) throw error;
      }
    }
    throw new Error('Не удалось обновить ветку');
  }

  return {
    list,
    save,
    url: (path) => `https://github.com/${repository}/blob/${branchRef}/${encodePath(path)}`,
  };
}
