import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { FsDataStore } from './fs.js';
import { GithubDataStore } from './github.js';
import { MemoryDataStore } from './memory.js';
import { ConflictError, type DataStore } from './types.js';

function contract(make: () => Promise<DataStore>): void {
  it('commit atómico, lectura y borrado', async () => {
    const s = await make();
    const r0 = await s.head();
    const { rev } = await s.commit({ expectedRev: r0, changes: { 'config/a.json': '{"a":1}', 'state/b.json': '{"b":2}' }, message: 'm1' });
    expect(rev).not.toBe(r0);
    const snap = await s.readAll();
    expect(snap.rev).toBe(rev);
    expect(snap.files.get('config/a.json')).toBe('{"a":1}');
    await s.commit({ expectedRev: rev, changes: { 'config/a.json': null }, message: 'm2' });
    expect((await s.readAll()).files.has('config/a.json')).toBe(false);
    expect((await s.readAll()).files.has('state/b.json')).toBe(true);
  });
  it('lanza ConflictError si la revisión esperada quedó obsoleta', async () => {
    const s = await make();
    const r0 = await s.head();
    await s.commit({ expectedRev: r0, changes: { 'config/x.json': '1' }, message: 'a' });
    await expect(s.commit({ expectedRev: r0, changes: { 'config/y.json': '2' }, message: 'b' })).rejects.toBeInstanceOf(ConflictError);
    expect((await s.readAll()).files.has('config/y.json')).toBe(false);
  });
  it('adjuntos: se confirman y leen por ruta, pero no viajan en readAll', async () => {
    const s = await make();
    const { rev } = await s.commit({ expectedRev: await s.head(), changes: { 'documents/members/m1/PHOTO.txt': 'data:image/png;base64,AAAA', 'state/m.json': '{}' }, message: 'doc' });
    const snap = await s.readAll();
    expect(snap.rev).toBe(rev);
    expect(snap.files.has('state/m.json')).toBe(true);
    expect(snap.files.has('documents/members/m1/PHOTO.txt')).toBe(false);
    expect(await s.readFile('documents/members/m1/PHOTO.txt')).toBe('data:image/png;base64,AAAA');
    expect(await s.readFile('documents/members/m1/RTN.txt')).toBeNull();
    await s.commit({ expectedRev: rev, changes: { 'documents/members/m1/PHOTO.txt': null }, message: 'quitar' });
    expect(await s.readFile('documents/members/m1/PHOTO.txt')).toBeNull();
  });
  it('rechaza rutas inseguras', async () => {
    const s = await make();
    await expect(s.commit({ expectedRev: await s.head(), changes: { '../evil.json': '1' }, message: 'x' })).rejects.toThrow();
  });
}

describe('MemoryDataStore', () => contract(async () => new MemoryDataStore()));

describe('FsDataStore', () => {
  const dirs: string[] = [];
  const make = async (): Promise<FsDataStore> => {
    const d = await mkdtemp(join(tmpdir(), 'coopasaportes-fs-'));
    dirs.push(d);
    return new FsDataStore(d);
  };
  afterAll(async () => { await Promise.all(dirs.map((d) => rm(d, { recursive: true, force: true }))); });
  contract(make);

  it('recupera un commit interrumpido tras escribir el journal pendiente', async () => {
    const d = await mkdtemp(join(tmpdir(), 'coopasaportes-fs-'));
    dirs.push(d);
    const s1 = new FsDataStore(d);
    const r0 = await s1.head();
    await writeFile(join(d, '_pending.json'), JSON.stringify({ rev: '0000000001', seq: 1, parent: r0, message: 'crash', at: new Date().toISOString(), changes: { 'state/z.json': '{"z":1}' } }));
    const s2 = new FsDataStore(d);
    expect(await s2.head()).toBe('0000000001');
    expect((await s2.readAll()).files.get('state/z.json')).toBe('{"z":1}');
  });
});

/** Servidor GitHub simulado: refs, commits, trees y blobs en memoria. */
function fakeGithub() {
  const blobs = new Map<string, string>();
  const trees = new Map<string, Map<string, string>>();
  const commits = new Map<string, { tree: string; parents: string[] }>();
  let n = 0;
  const id = (p: string): string => `${p}${++n}`;
  const root = id('tree');
  trees.set(root, new Map());
  const c0 = id('commit');
  commits.set(c0, { tree: root, parents: [] });
  let ref = c0;
  const calls: { method: string; path: string; body?: any }[] = [];
  const reply = (status: number, json: unknown): Response => new Response(JSON.stringify(json), { status });
  const fetchImpl = (async (url: string, init: RequestInit = {}) => {
    const path = new URL(url).pathname.replace('/repos/o/r', '');
    const method = init.method ?? 'GET';
    const body = init.body ? JSON.parse(init.body as string) : undefined;
    calls.push({ method, path, body });
    if (method === 'GET' && path === '/git/ref/heads/data') return reply(200, { object: { sha: ref } });
    const contents = path.match(/^\/contents\/(.+)$/);
    if (method === 'GET' && contents) {
      const sha = trees.get(commits.get(ref)!.tree)!.get(decodeURIComponent(contents[1]!));
      return sha ? new Response(blobs.get(sha)!, { status: 200 }) : reply(404, {});
    }
    let m = path.match(/^\/git\/commits\/(.+)$/);
    if (method === 'GET' && m) { const c = commits.get(m[1]!); return c ? reply(200, { sha: m[1], tree: { sha: c.tree } }) : reply(404, {}); }
    m = path.match(/^\/git\/trees\/(.+)$/);
    if (method === 'GET' && m) {
      const t = trees.get(m[1]!)!;
      return reply(200, { tree: [...t].map(([p, sha]) => ({ path: p, type: 'blob', sha })), truncated: false });
    }
    m = path.match(/^\/git\/blobs\/(.+)$/);
    if (method === 'GET' && m) return reply(200, { content: Buffer.from(blobs.get(m[1]!)!).toString('base64'), encoding: 'base64' });
    if (method === 'POST' && path === '/git/blobs') { const sha = id('blob'); blobs.set(sha, body.content); return reply(201, { sha }); }
    if (method === 'POST' && path === '/git/trees') {
      const next = new Map(trees.get(body.base_tree)!);
      for (const e of body.tree) { if (e.sha === null) next.delete(e.path); else next.set(e.path, e.sha); }
      const sha = id('tree'); trees.set(sha, next); return reply(201, { sha });
    }
    if (method === 'POST' && path === '/git/commits') { const sha = id('commit'); commits.set(sha, { tree: body.tree, parents: body.parents }); return reply(201, { sha }); }
    if (method === 'PATCH' && path === '/git/refs/heads/data') {
      const c = commits.get(body.sha)!;
      if (body.force !== false || c.parents[0] !== ref) return reply(422, { message: 'Update is not a fast forward' });
      ref = body.sha; return reply(200, { object: { sha: ref } });
    }
    return reply(404, { message: `no simulado: ${method} ${path}` });
  }) as unknown as typeof fetch;
  return { fetchImpl, calls, moveRef: () => { const sha = id('commit'); commits.set(sha, { tree: commits.get(ref)!.tree, parents: [ref] }); ref = sha; } };
}

describe('GithubDataStore (fetch simulado)', () => {
  const make = (): { store: GithubDataStore; gh: ReturnType<typeof fakeGithub> } => {
    const gh = fakeGithub();
    return { gh, store: new GithubDataStore({ owner: 'o', repo: 'r', branch: 'data', token: 't', fetchImpl: gh.fetchImpl, apiBase: 'https://api.test' }) };
  };
  contract(async () => make().store);

  it('usa base_tree, padre único y PATCH con force:false', async () => {
    const { store, gh } = make();
    const r0 = await store.head();
    await store.commit({ expectedRev: r0, changes: { 'state/loans/a.json': '{"x":1}' }, message: 'msg' });
    const tree = gh.calls.find((c) => c.path === '/git/trees' && c.method === 'POST')!;
    expect(tree.body.base_tree).toBeTruthy();
    expect(gh.calls.find((c) => c.path === '/git/commits' && c.method === 'POST')!.body.parents).toEqual([r0]);
    expect(gh.calls.find((c) => c.method === 'PATCH')!.body.force).toBe(false);
  });

  it('convierte el rechazo no fast-forward en ConflictError y no avanza la rama', async () => {
    const { store, gh } = make();
    const r0 = await store.head();
    const inner = gh.fetchImpl;
    let moved = false;
    const racing = new GithubDataStore({
      owner: 'o', repo: 'r', branch: 'data', token: 't', apiBase: 'https://api.test',
      fetchImpl: (async (u: string, i?: RequestInit) => {
        if (!moved && i?.method === 'POST' && String(u).endsWith('/git/commits')) { moved = true; gh.moveRef(); }
        return inner(u, i);
      }) as typeof fetch});
    await expect(racing.commit({ expectedRev: r0, changes: { 'state/a.json': '1' }, message: 'x' })).rejects.toBeInstanceOf(ConflictError);
    expect((await store.readAll()).files.has('state/a.json')).toBe(false);
  });

  it('rechaza rutas fuera de los prefijos permitidos', async () => {
    const { store } = make();
    await expect(store.commit({ expectedRev: await store.head(), changes: { '.github/workflows/x.yml': 'x' }, message: 'x' })).rejects.toThrow();
  });
});
