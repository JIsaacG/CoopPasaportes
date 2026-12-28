import { randomBytes } from 'node:crypto';
import { PGlite } from '@electric-sql/pglite';
import type { FastifyInstance } from 'fastify';
import { buildApp, type BuiltApp } from './app.js';
import type { Config } from './config.js';
import { PgBackend } from './db/backend.js';
import { PiiCipher } from './db/cifrado.js';
import { loadDocs } from './db/mapa.js';
import { migrate, type SqlClient } from './db/migrate.js';
import { liteClient, PgliteRunner } from './db/pglite.js';
import { pgSeedTarget } from './db/semilla.js';
import type { Mailer } from './mail/mailer.js';
import { seedDatabase, SEED_ADMIN } from './seed/seed.js';
import { MemoryBlobStore } from './store/blobs.js';
import { MemoryDataStore } from './store/memory.js';
import type { Snapshot } from './store/types.js';

export const TEST_NOW = new Date('2026-10-16T18:00:00Z');
export const TEST_CONFIG: Config = {
  port: 0, corsOrigins: ['http://localhost:5173'], sessionSecret: 'test-secret-test-secret-test-secret-1234', sealSecret: 'test-seal-test-seal-test-seal-test-seal', sessionTtlSeconds: 3600,
  dataStore: 'fs', dataDir: '.data-test', production: false, mail: null, cronSecret: 'test-cron-secret', appUrl: 'https://coopasaportes.test'};

/**
 * Almacén de las pruebas de la API: documentos en memoria (por defecto) o PostgreSQL con TEST_STORE=postgres
 * (PGlite: esquema real, RLS, sesiones en la base y datos personales cifrados; datos ficticios).
 */
export const TEST_STORE: 'documentos' | 'postgres' = process.env.TEST_STORE === 'postgres' ? 'postgres' : 'documentos';

export interface Harness extends BuiltApp {
  /** Solo con documentos: el almacén en memoria. */
  store: MemoryDataStore;
  /** Todos los documentos, sin filtro de sesión (para verificar lo guardado). */
  files(): Promise<Snapshot>;
  /** Un adjunto guardado (data URL) o null. */
  blob(path: string): Promise<string | null>;
  /** Solo con PostgreSQL: consultas como propietario (sin RLS), para verificar lo que quedó en la base. */
  owner?: SqlClient;
  login(username?: string, password?: string): Promise<string>;
  call<T = any>(token: string | null, method: 'GET' | 'POST' | 'PUT' | 'DELETE', url: string, body?: unknown, headers?: Record<string, string>): Promise<{ status: number; body: T }>;
}

const cipher = new PiiCipher({ version: 1, keys: new Map([[1, randomBytes(32)]]), indexKey: randomBytes(32) });

/** Base con el esquema y la siembra ficticia, preparada una vez por archivo de pruebas; cada arnés trabaja sobre una copia. */
const templates = new Map<string, Promise<{ lite: PGlite; blobs: Map<string, string> }>>();
function pgTemplate(now: Date): Promise<{ lite: PGlite; blobs: Map<string, string> }> {
  let template = templates.get(now.toISOString());
  if (template) return template;
  template = (async () => {
    const lite = await PGlite.create();
    const db = liteClient(lite);
    await migrate(db);
    // Sin segundo factor todavía en la aplicación: la política solo se relaja en pruebas (la cambia el propietario).
    await db.exec('UPDATE coopasaportes.security_policy SET mfa_required_for_staff = false');
    const blobs = new MemoryBlobStore();
    const backend = new PgBackend({ db: new PgliteRunner(lite), cipher, blobs });
    await seedDatabase(pgSeedTarget({ owner: db, backend, cipher, blobs }), { today: now });
    return { lite, blobs: blobs.files };
  })();
  templates.set(now.toISOString(), template);
  return template;
}

export async function makeHarness(opts: { seed?: boolean; now?: Date; mailer?: Mailer | null; backend?: 'documentos' | 'postgres' } = {}): Promise<Harness> {
  const now = opts.now ?? TEST_NOW;
  const kind = opts.backend ?? TEST_STORE;
  const store = new MemoryDataStore();
  let built: BuiltApp;
  let files: Harness['files'];
  let blob: Harness['blob'];
  let owner: SqlClient | undefined;
  if (kind === 'postgres') {
    if (opts.seed === false) throw new Error('El arnés con PostgreSQL siempre parte de la siembra');
    const t = await pgTemplate(now);
    const lite = (await t.lite.clone()) as PGlite;
    const blobs = new MemoryBlobStore();
    for (const [p, c] of t.blobs) blobs.files.set(p, c);
    const backend = new PgBackend({ db: new PgliteRunner(lite), cipher, blobs });
    built = await buildApp({ store: backend, config: { ...TEST_CONFIG, dataStore: 'postgres' }, clock: () => now, mailer: opts.mailer ?? null });
    // Como propietario (sin RLS): lo que quedó guardado, para verificarlo.
    files = async () => ({ rev: 'pg', files: (await loadDocs(liteClient(lite), cipher)).files });
    blob = (p) => blobs.get(p);
    owner = liteClient(lite);
  } else {
    if (opts.seed !== false) await seedDatabase(store, { today: now });
    built = await buildApp({ store, config: TEST_CONFIG, clock: () => now, mailer: opts.mailer ?? null });
    files = () => store.readAll();
    blob = (p) => store.readFile(p);
  }
  const app: FastifyInstance = built.app;
  const call: Harness['call'] = async (token, method, url, body, headers) => {
    const res = await app.inject({
      method, url: `/api${url}`, headers: { ...(token ? { authorization: `Bearer ${token}` } : {}), ...headers },
      ...(body !== undefined ? { payload: body as object } : {})});
    return { status: res.statusCode, body: res.json() };
  };
  const login: Harness['login'] = async (u = SEED_ADMIN.username, p = SEED_ADMIN.password) => {
    const r = await call(null, 'POST', '/auth/login', { username: u, password: p });
    if (r.status !== 200) throw new Error(`login falló: ${JSON.stringify(r.body)}`);
    return r.body.data.token as string;
  };
  return { ...built, store, files, blob, call, login, ...(owner ? { owner } : {}) };
}
