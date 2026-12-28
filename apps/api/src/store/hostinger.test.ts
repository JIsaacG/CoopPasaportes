import { describe, expect, it } from 'vitest';
import { createStore, loadConfig } from '../config.js';
import { D } from '../core/repo.js';
import { proofPlace } from '@coopasaportes/contracts';
import { BlobOffloadStore, HostingerBlobs } from './hostinger.js';
import { MemoryDataStore } from './memory.js';
import { ConflictError, type CommitArgs } from './types.js';

const TOKEN = 't'.repeat(64);
// PNG 1x1 real: el servidor (como finfo en index.php) deduce el tipo de los bytes.
const PNG = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';
const PDF = `data:application/pdf;base64,${Buffer.from('%PDF-1.4 prueba').toString('base64')}`;

/** Imita infra/hostinger-archivos/index.php: token, ruta segura, tipo por contenido, PUT/GET/DELETE. */
function fakeHostinger() {
  const files = new Map<string, Buffer>();
  const calls: { method: string; path: string }[] = [];
  let failNext: number | null = null;
  const sniff = (b: Buffer): string | null =>
    b[0] === 0x89 && b.toString('latin1', 1, 4) === 'PNG' ? 'image/png' : b.toString('latin1', 0, 5) === '%PDF-' ? 'application/pdf' : null;
  const json = (status: number, body: unknown): Response => new Response(JSON.stringify(body), { status });
  const fetchImpl = (async (input: URL | string, init: RequestInit = {}) => {
    const url = new URL(String(input));
    const method = init.method ?? 'GET';
    const path = url.searchParams.get('path') ?? '';
    calls.push({ method, path });
    if (failNext) { const s = failNext; failNext = null; return json(s, { error: 'FALLA_SIMULADA' }); }
    if ((init.headers as Record<string, string>)['X-Storage-Token'] !== TOKEN) return json(401, { error: 'UNAUTHORIZED' });
    if (!/^[A-Za-z0-9][A-Za-z0-9_.@-]*(\/[A-Za-z0-9][A-Za-z0-9_.@-]*)*$/.test(path) || path.includes('..')) return json(400, { error: 'INVALID_PATH' });
    if (method === 'PUT') {
      const bytes = Buffer.from(init.body as Uint8Array);
      if (!sniff(bytes)) return json(415, { error: 'UNSUPPORTED_TYPE' });
      files.set(path, bytes);
      return json(201, { path });
    }
    if (method === 'GET') {
      const b = files.get(path);
      return b ? new Response(b, { status: 200, headers: { 'Content-Type': sniff(b)! } }) : json(404, { error: 'NOT_FOUND' });
    }
    if (method === 'DELETE') { files.delete(path); return new Response(null, { status: 204 }); }
    return json(405, { error: 'METHOD_NOT_ALLOWED' });
  }) as unknown as typeof fetch;
  return { files, calls, fetchImpl, failWith: (s: number) => { failNext = s; } };
}

function setup(token = TOKEN) {
  const host = fakeHostinger();
  const inner = new MemoryDataStore();
  const store = new BlobOffloadStore(inner, new HostingerBlobs({ url: 'https://h.test/archivos/', token, fetchImpl: host.fetchImpl }));
  return { host, inner, store };
}

describe('BlobOffloadStore (Hostinger simulado)', () => {
  it('los adjuntos van a Hostinger como bytes reales y el resto al almacén de datos', async () => {
    const { host, inner, store } = setup();
    const p = 'documents/socios/0012_ana/credito/0012_ana_credito_2026-11-02_rec_2026_000001.png';
    await store.commit({ expectedRev: await store.head(), changes: { [p]: PNG, 'state/a.json': '{}' }, message: 'm' });
    expect(host.files.get(p)!.subarray(1, 4).toString()).toBe('PNG');
    expect(await inner.readFile(p)).toBeNull();
    expect((await store.readAll()).files.get('state/a.json')).toBe('{}');
    expect(await store.readFile(p)).toBe(PNG);
  });

  it('un commit sin adjuntos no llama a Hostinger', async () => {
    const { host, store } = setup();
    await store.commit({ expectedRev: await store.head(), changes: { 'state/a.json': '{}' }, message: 'm' });
    expect(host.calls).toHaveLength(0);
  });

  it('lee de la ruta antigua los adjuntos que siguen en el almacén de datos y al borrarlos los quita de ahí', async () => {
    const { inner, store } = setup();
    const legacy = 'documents/receipts/r1.txt';
    await inner.commit({ expectedRev: await inner.head(), changes: { [legacy]: PNG }, message: 'antiguo' });
    expect(await store.readFile(legacy)).toBe(PNG);
    await store.commit({ expectedRev: await store.head(), changes: { [legacy]: null }, message: 'quitar' });
    expect(await inner.readFile(legacy)).toBeNull();
    expect(await store.readFile(legacy)).toBeNull();
  });

  it('con la revisión obsoleta lanza ConflictError sin subir nada', async () => {
    const { host, store } = setup();
    const r0 = await store.head();
    await store.commit({ expectedRev: r0, changes: { 'state/a.json': '1' }, message: 'a' });
    await expect(store.commit({ expectedRev: r0, changes: { 'documents/x/y.png': PNG }, message: 'b' })).rejects.toBeInstanceOf(ConflictError);
    expect(host.calls.filter((c) => c.method === 'PUT')).toHaveLength(0);
  });

  it('si el commit falla tras subir, borra los adjuntos nuevos pero no los que ya existían', async () => {
    const { host, inner, store } = setup();
    await store.commit({ expectedRev: await store.head(), changes: { 'documents/x/viejo.png': PNG }, message: 'a' });
    const failing = new BlobOffloadStore(
      { head: () => inner.head(), readAll: (r) => inner.readAll(r), readFile: (p) => inner.readFile(p), commit: async (_a: CommitArgs) => { throw new Error('caída'); } },
      new HostingerBlobs({ url: 'https://h.test/archivos/', token: TOKEN, fetchImpl: host.fetchImpl }),
    );
    await expect(failing.commit({ expectedRev: await inner.head(), changes: { 'documents/x/nuevo.pdf': PDF, 'documents/x/viejo.png': PNG }, message: 'b' })).rejects.toThrow('caída');
    expect(host.files.has('documents/x/nuevo.pdf')).toBe(false);
    expect(host.files.has('documents/x/viejo.png')).toBe(true);
  });

  it('si Hostinger falla no se confirma el commit', async () => {
    const { host, store } = setup();
    const r0 = await store.head();
    host.failWith(500);
    await expect(store.commit({ expectedRev: r0, changes: { 'documents/x/a.png': PNG, 'state/a.json': '{}' }, message: 'x' })).rejects.toThrow(/500/);
    expect(await store.head()).toBe(r0);
  });

  it('con un token incorrecto falla y no se confirma nada', async () => {
    const { store } = setup('otro');
    const r0 = await store.head();
    await expect(store.commit({ expectedRev: r0, changes: { 'documents/x/a.png': PNG }, message: 'x' })).rejects.toThrow(/401/);
    expect(await store.head()).toBe(r0);
  });

  it('rechaza contenido que no es data URL', async () => {
    const { store } = setup();
    await expect(store.commit({ expectedRev: await store.head(), changes: { 'documents/x/a.png': 'texto' }, message: 'x' })).rejects.toThrow(/formato inesperado/);
  });
});

describe('rutas de adjuntos por socio', () => {
  const m = { code: 'S_0012', first_names: 'María José', last_names: 'López Ñúñez' };
  const who = 's_0012_maria_jose_lopez_nunez';
  it('carpeta <codigo>_<nombre> sin tildes; expediente, ahorro por tipo y préstamos por tipo y número', () => {
    expect(D.receiptProof(m, { area: 'ahorro', type: 'general' }, '2026-11-02', 'REC-2026-000124', 'image/jpeg'))
      .toBe(`documents/socios/${who}/ahorro/general/${who}_ahorro_general_2026-11-02_rec_2026_000124.jpg`);
    expect(D.receiptProof(m, { area: 'ahorro', type: }, '2026-02-05', 'REC-2026-000125', 'image/jpeg'))
      .toBe(`documents/socios/${who}/ahorro/aportaciones/${who}_ahorro_aportaciones_2026-02-05_rec_2026_000125.jpg`);
    const loans = { NORMAL: 'general', aportaciones: RAPIDO: MORA: 'reestructura_mora' } as const;
    for (const [product, folder] of Object.entries(loans)) {
      expect(D.receiptProof(m, { area: 'prestamos', product: product as keyof typeof loans, loan: 'PR-2026-0007' }, '2026-11-02', 'REC-2026-000123', 'application/pdf'))
        .toBe(`documents/socios/${who}/prestamos/${folder}/pr_2026_0007/${who}_prestamo_${folder}_pr_2026_0007_2026-11-02_rec_2026_000123.pdf`);
    }
    expect(D.memberDoc(m, 'DNI_FRONT', 'image/png')).toBe(`documents/socios/${who}/expediente/${who}_dni_frente.png`);
    expect(D.memberDoc(m, 'PHOTO', 'image/jpeg')).toBe(`documents/socios/${who}/expediente/${who}_foto.jpg`);
  });
  it('el tipo sale del recibo: el préstamo al que abona, o el aportaciones si es solo aportaciones', () => {
    const loan = () => ({ product_code: as const, number: 'PR-1' });
    expect(proofPlace([{ component: }], loan)).toEqual({ area: 'ahorro', type: });
    expect(proofPlace([{ component: 'CONTRIBUTION' }, { component: }], loan)).toEqual({ area: 'ahorro', type: 'general' });
    expect(proofPlace([{ component: 'CONTRIBUTION' }, { component: 'CAPITAL', loan_id: 'x' }], loan)).toEqual({ area: 'prestamos', product: loan: 'PR-1' });
  });
  it('las rutas cumplen el formato de object_key de la base, aun con nombres y números largos', () => {
    const key = /^[a-z0-9][a-z0-9/_.-]{9,299}$/;
    const long = { code: 'X'.repeat(40), first_names: 'Nombre '.repeat(20), last_names: 'Apellido '.repeat(20) };
    expect(D.receiptProof(long, { area: 'prestamos', product: loan: 'N'.repeat(60) }, '2026-11-02', 'R'.repeat(60), 'image/webp')).toMatch(key);
    expect(D.memberDoc({ code: 'AB', first_names: '¡¿', last_names: '' }, 'RTN', 'image/png')).toMatch(key);
  });
});

describe('createStore con Hostinger', () => {
  const base = { DATA_STORE: 'fs', DATA_DIR: '.data-test-no-usado' } as NodeJS.ProcessEnv;
  it('sin variables usa solo el almacén de datos', () => {
    expect(createStore(loadConfig(base), base)).not.toBeInstanceOf(BlobOffloadStore);
  });
  it('con ambas variables envuelve el almacén', () => {
    const env = { ...base, HOSTINGER_STORAGE_URL: 'https://h.test/archivos/', HOSTINGER_STORAGE_TOKEN: TOKEN };
    expect(createStore(loadConfig(env), env)).toBeInstanceOf(BlobOffloadStore);
  });
  it('exige las dos variables y https', () => {
    const solo = { ...base, HOSTINGER_STORAGE_URL: 'https://h.test/archivos/' };
    expect(() => createStore(loadConfig(solo), solo)).toThrow(/juntas/);
    const http = { ...solo, HOSTINGER_STORAGE_TOKEN: TOKEN, HOSTINGER_STORAGE_URL: 'http://h.test/' };
    expect(() => createStore(loadConfig(http), http)).toThrow(/https/);
  });
});
