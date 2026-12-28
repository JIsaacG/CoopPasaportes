import { assertSafePath, BLOB_ROOT, ConflictError, type CommitArgs, type DataStore, type Snapshot } from './types.js';

export interface GithubStoreOptions {
  owner: string;
  repo: string;
  branch: string;
  token: string;
  apiBase?: string;
  fetchImpl?: typeof fetch;
  /** Solo se leen/escriben rutas bajo estos prefijos de primer nivel (además de los adjuntos en BLOB_ROOT, que no entran en readAll). */
  allowedRoots?: string[];
}

const DEFAULT_ROOTS = ['config', 'state', 'indexes', 'events', 'journals', 'receipts', 'audit', 'counters.json'];

interface TreeEntry { path: string; type: string; sha: string }

/** API Git objects: blobs -> tree (base_tree) -> commit (padre = expectedRev) -> PATCH ref con force:false. */
export class GithubDataStore implements DataStore {
  private readonly base: string;
  private readonly fetchImpl: typeof fetch;
  private readonly roots: string[];
  private blobCache = new Map<string, string>();

  constructor(private readonly o: GithubStoreOptions) {
    this.base = `${o.apiBase ?? 'https://api.github.com'}/repos/${o.owner}/${o.repo}`;
    this.fetchImpl = o.fetchImpl ?? fetch;
    this.roots = o.allowedRoots ?? DEFAULT_ROOTS;
  }

  private async call<T>(method: string, path: string, body?: unknown, okStatuses: number[] = [200, 201]): Promise<{ status: number; json: T }> {
    const res = await this.fetchImpl(`${this.base}${path}`, {
      method,
      headers: {
        Authorization: `Bearer ${this.o.token}`,
        Accept: 'application/vnd.github+json',
        'X-GitHub-Api-Version': '2022-11-28',
        'Content-Type': 'application/json'},
      body: body === undefined ? undefined : JSON.stringify(body)});
    const text = await res.text();
    const json = (text ? JSON.parse(text) : {}) as T;
    if (!okStatuses.includes(res.status)) {
      const err = new Error(`GitHub ${method} ${path} -> ${res.status}`) as Error & { status: number };
      err.status = res.status;
      throw err;
    }
    return { status: res.status, json };
  }

  private allowed(path: string): boolean {
    return this.roots.some((r) => path === r || path.startsWith(`${r}/`));
  }
  private writable(path: string): boolean {
    return this.allowed(path) || path.startsWith(`${BLOB_ROOT}/`);
  }

  async head(): Promise<string> {
    const { json } = await this.call<{ object: { sha: string } }>('GET', `/git/ref/heads/${this.o.branch}`);
    return json.object.sha;
  }

  private async blob(sha: string): Promise<string> {
    const hit = this.blobCache.get(sha);
    if (hit !== undefined) return hit;
    const { json } = await this.call<{ content: string; encoding: string }>('GET', `/git/blobs/${sha}`);
    const text = json.encoding === 'base64' ? Buffer.from(json.content, 'base64').toString('utf8') : json.content;
    this.blobCache.set(sha, text);
    return text;
  }

  async readAll(rev?: string): Promise<Snapshot> {
    const commitSha = rev ?? (await this.head());
    const { json: commit } = await this.call<{ tree: { sha: string } }>('GET', `/git/commits/${commitSha}`);
    const { json: tree } = await this.call<{ tree: TreeEntry[]; truncated?: boolean }>('GET', `/git/trees/${commit.tree.sha}?recursive=1`);
    if (tree.truncated) throw new Error('Árbol de datos truncado: se requiere particionar la lectura');
    const entries = tree.tree.filter((e) => e.type === 'blob' && this.allowed(e.path));
    const files = new Map<string, string>();
    let next = 0;
    const worker = async (): Promise<void> => {
      for (;;) {
        const e = entries[next++];
        if (!e) return;
        files.set(e.path, await this.blob(e.sha));
      }
    };
    await Promise.all(Array.from({ length: Math.min(8, entries.length) }, worker));
    return { rev: commitSha, files };
  }

  async readFile(path: string): Promise<string | null> {
    assertSafePath(path);
    if (!this.writable(path)) throw new Error(`Ruta fuera de los prefijos permitidos: ${path}`);
    const encoded = path.split('/').map(encodeURIComponent).join('/');
    const res = await this.fetchImpl(`${this.base}/contents/${encoded}?ref=${encodeURIComponent(this.o.branch)}`, {
      headers: { Authorization: `Bearer ${this.o.token}`, Accept: 'application/vnd.github.raw+json', 'X-GitHub-Api-Version': '2022-11-28' }});
    if (res.status === 404) return null;
    if (!res.ok) {
      const err = new Error(`GitHub GET contents/${path} -> ${res.status}`) as Error & { status: number };
      err.status = res.status;
      throw err;
    }
    return res.text();
  }

  async commit(a: CommitArgs): Promise<{ rev: string }> {
    for (const p of Object.keys(a.changes)) {
      assertSafePath(p);
      if (!this.writable(p)) throw new Error(`Ruta fuera de los prefijos permitidos: ${p}`);
    }
    const actual = await this.head();
    if (actual !== a.expectedRev) throw new ConflictError(a.expectedRev, actual);
    const { json: parent } = await this.call<{ tree: { sha: string } }>('GET', `/git/commits/${a.expectedRev}`);
    const tree: { path: string; mode: '100644'; type: 'blob'; sha: string | null }[] = [];
    for (const [path, content] of Object.entries(a.changes)) {
      if (content === null) {
        tree.push({ path, mode: '100644', type: 'blob', sha: null });
        continue;
      }
      const { json } = await this.call<{ sha: string }>('POST', '/git/blobs', { content, encoding: 'utf-8' });
      this.blobCache.set(json.sha, content);
      tree.push({ path, mode: '100644', type: 'blob', sha: json.sha });
    }
    const { json: newTree } = await this.call<{ sha: string }>('POST', '/git/trees', { base_tree: parent.tree.sha, tree });
    const { json: newCommit } = await this.call<{ sha: string }>('POST', '/git/commits', {
      message: a.message,
      tree: newTree.sha,
      parents: [a.expectedRev]});
    try {
      await this.call('PATCH', `/git/refs/heads/${this.o.branch}`, { sha: newCommit.sha, force: false });
    } catch (e) {
      const status = (e as { status?: number }).status;
      if (status === 422 || status === 409) throw new ConflictError(a.expectedRev, await this.head().catch(() => 'desconocida'));
      throw e;
    }
    return { rev: newCommit.sha };
  }
}
