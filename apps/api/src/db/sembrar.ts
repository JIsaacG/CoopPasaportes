/**
 * Siembra datos FICTICIOS en una rama de pruebas de Neon para usar la API con DATA_STORE=postgres.
 *   cd apps/api && npx tsx --env-file=../../.env.neon.pruebas src/db/sembrar.ts --guardar-en ../../.env.neon.pruebas --sin-mfa
 *
 * Antes: migraciones y login de la API (aplicar.ts). Se niega si la base ya tiene datos, y con NEON_BRANCH=main salvo con
 * --confirmo-main (producción de pruebas con datos ficticios: hay que vaciarla antes de cargar datos reales).
 * Con --guardar-en, si faltan PII_KEY y PII_INDEX_KEY las genera y las agrega a ese archivo (no se imprimen).
 * --sin-mfa: la aplicación todavía no tiene segundo factor y, sin él, la base no deja al personal registrar operaciones.
 * Relaja la política de esta base (docs/seguridad/BASE_DE_DATOS.md §4): debe volver a activarse antes de cargar datos reales.
 * Adjuntos: Hostinger si HOSTINGER_STORAGE_URL y HOSTINGER_STORAGE_TOKEN están definidas (bajo BLOB_PREFIX si lo está);
 * si no, DATA_DIR/adjuntos (por defecto apps/api/.data/adjuntos, ignorado por Git) y el sitio no los verá.
 */
import { randomBytes } from 'node:crypto';
import { readFile, writeFile } from 'node:fs/promises';
import pg from 'pg';
import { seedDatabase, SEED_ADMIN } from '../seed/seed.js';
import { createBlobStore, loadConfig } from '../config.js';
import { PgBackend, PgPoolRunner } from './backend.js';
import { PiiCipher, piiKeysFrom } from './cifrado.js';
import { neonClientConfig, sqlClient } from './neon.js';
import { pgSeedTarget } from './semilla.js';

const branch = process.env.NEON_BRANCH;
const direct = process.env.DATABASE_URL_UNPOOLED;
const app = process.env.DATABASE_URL_APP;
if (!branch) throw new Error('Falta NEON_BRANCH');
if ((branch === 'main' || branch === 'production') && !process.argv.includes('--confirmo-main')) throw new Error(`NEON_BRANCH=${branch}: sembrar datos ficticios en producción exige --confirmo-main`);
if (!direct || !app) throw new Error('Faltan DATABASE_URL_UNPOOLED y DATABASE_URL_APP (ejecute antes aplicar.ts con --guardar-en)');
const outIdx = process.argv.indexOf('--guardar-en');
const out = outIdx > 0 ? process.argv[outIdx + 1] : undefined;

let keys = piiKeysFrom(process.env);
if (!keys) {
  if (!out) throw new Error('Faltan PII_KEY y PII_INDEX_KEY: use --guardar-en para generarlas');
  const fresh = { PII_KEY: randomBytes(32).toString('base64'), PII_INDEX_KEY: randomBytes(32).toString('base64'), PII_KEY_VERSION: '1' };
  const prev = await readFile(out, 'utf8').catch(() => '');
  await writeFile(out, `${prev.replace(/\n?$/, '\n')}${Object.entries(fresh).map(([k, v]) => `${k}="${v}"`).join('\n')}\n`);
  keys = piiKeysFrom({ ...process.env, ...fresh })!;
  console.log(`[${branch}] claves de datos personales generadas y guardadas en ${out}`);
}
const cipher = new PiiCipher(keys);

const owner = new pg.Client(neonClientConfig(direct));
await owner.connect();
const runner = new PgPoolRunner(app, 2);
try {
  const db = sqlClient(owner);
  if (process.argv.includes('--sin-mfa')) {
    await db.exec('UPDATE coopasaportes.security_policy SET mfa_required_for_staff = false');
    console.log(`[${branch}] política: MFA del personal desactivado (la aplicación aún no tiene segundo factor; reactivarlo antes de cargar datos reales)`);
  }
  const blobs = createBlobStore(loadConfig(), process.env);
  const backend = new PgBackend({ db: runner, cipher, blobs });
  const r = await seedDatabase(pgSeedTarget({ owner: db, backend, cipher, blobs }), {});
  if (r.skipped) {
    console.log(`[${branch}] la base ya tiene datos: no se sembró nada`);
  } else {
    console.log(`[${branch}] siembra lista (${r.revision} eventos). Datos FICTICIOS.`);
    console.log(`[${branch}] cuenta de revisión: ${SEED_ADMIN.username} / ${SEED_ADMIN.password} (cámbiela antes de compartir)`);
    for (const u of r.demoUsers) console.log(`[${branch}] demo ${u.role}: ${u.username} / ${u.password}`);
  }
} finally {
  await runner.close();
  await owner.end();
}
