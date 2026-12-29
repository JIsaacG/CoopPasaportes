/**
 * Restaura un respaldo de respaldo.ts en una rama de Neon y deja todo como estaba al respaldar (docs/seguridad/RESPALDOS.md).
 *   cd apps/api && npx tsx --env-file=../../.env.neon.<rama> src/db/restaurar.ts --archivo <respaldo.zip>
 *       ensayo: abre el archivo con RESPALDO_CLAVE, verifica cada huella y muestra qué haría; no cambia nada.
 *   ... --aplicar                     carga la base en una rama vacía y comprueba tabla por tabla que quedó idéntica
 *   ... --aplicar --reemplazar        si la rama ya tiene datos, los BORRA y pone los del respaldo
 *   ... --subir-adjuntos              sube a Hostinger los adjuntos que falten o no coincidan (HOSTINGER_*, BLOB_PREFIX)
 *   ... --guardar-claves-en <archivo> deja PII_KEY y PII_INDEX_KEY del respaldo en ese archivo (no las imprime)
 * En main exige además --confirmo-main y un ensayo previo en otra rama (CLAUDE.md); antes de reemplazar main, haga una rama
 * de Neon desde main para poder volver atrás. Corre como propietario (DATABASE_URL_UNPOOLED). Imprime solo conteos.
 */
import { createHash } from 'node:crypto';
import { readFile, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import pg from 'pg';
import { HostingerBlobs } from '../store/hostinger.js';
import { HostingerBlobStore, PrefixedBlobStore, type BlobStore } from '../store/blobs.js';
import { loadMigrations } from './migrate.js';
import { neonClientConfig, sqlClient } from './neon.js';
import {
  BLOB_DIR, DUMP_MIGRATIONS, DUMP_SCHEMA, FINGERPRINT_SETTINGS, KEYS, checkPassword, financialSummary, openBackup, tableFingerprints} from './respaldo/formato.js';
import { pgTarget, runPg } from './respaldo/pgtools.js';

const arg = (name: string): string | undefined => {
  const i = process.argv.indexOf(name);
  return i >= 0 ? process.argv[i + 1] : undefined;
};
const has = (f: string) => process.argv.includes(f);
const env = process.env;
const branch = env.NEON_BRANCH;
const direct = env.DATABASE_URL_UNPOOLED;
const file = arg('--archivo');
const apply = has('--aplicar');
const replace = has('--reemplazar');
const uploadBlobs = has('--subir-adjuntos');
const keysOut = arg('--guardar-claves-en');
if (!branch) throw new Error('Falta NEON_BRANCH');
if (!direct) throw new Error('Falta DATABASE_URL_UNPOOLED (conexión directa del propietario)');
if (!file) throw new Error('Falta --archivo <respaldo.zip>');
if ((branch === 'main' || branch === 'production') && apply && !has('--confirmo-main')) throw new Error(`NEON_BRANCH=${branch}: restaurar producción exige --confirmo-main (y un ensayo previo en otra rama)`);
const password = checkPassword(env.RESPALDO_CLAVE);
const blobs: BlobStore | null = env.HOSTINGER_STORAGE_URL && env.HOSTINGER_STORAGE_TOKEN
  ? (() => {
      const base = new HostingerBlobStore(new HostingerBlobs({ url: env.HOSTINGER_STORAGE_URL!, token: env.HOSTINGER_STORAGE_TOKEN!, timeoutMs: 60_000 }));
      return env.BLOB_PREFIX ? new PrefixedBlobStore(base, env.BLOB_PREFIX) : base;
    })()
  : null;
if (uploadBlobs && !blobs) throw new Error('--subir-adjuntos necesita HOSTINGER_STORAGE_URL y HOSTINGER_STORAGE_TOKEN');

const log = (s: string) => console.log(`[${branch}] ${s}`);
const work = await mkdtemp(join(tmpdir(), 'coopasaportes-restaurar-'));
let failed = false;

/** Los roles de grupo que nombran los permisos de la copia (no viajan en pg_dump: son de la rama, no del esquema). */
const GROUP_ROLES = ['coopasaportes_app', 'coopasaportes_lectura', 'coopasaportes_respaldo'];

try {
  const m = await openBackup(resolve(file), password, work);
  const filas = Object.values(m.tablas).reduce((a, t) => a + t.filas, 0);
  log(`respaldo del ${m.fecha} (rama ${m.rama}, PostgreSQL ${m.servidor}): contraseña correcta y ${Object.keys(m.archivos).length} archivos íntegros`);
  log(`contiene ${Object.keys(m.tablas).length} tablas, ${filas} filas, ${m.adjuntos.guardados} adjuntos, migraciones hasta ${m.migraciones.at(-1)}`);
  if (m.adjuntos.faltantes.length) log(`ATENCIÓN: al respaldar ya faltaban ${m.adjuntos.faltantes.length} adjuntos en Hostinger; esos no vienen en la copia`);

  const code = (await loadMigrations()).map((x) => x.version);
  const unknown = m.migraciones.filter((v) => !code.includes(v));
  if (unknown.length) throw new Error(`El respaldo tiene migraciones que este código no conoce (${unknown.join(', ')}): actualice el código antes de restaurar`);
  const pending = code.filter((v) => !m.migraciones.includes(v));

  const client = new pg.Client(neonClientConfig(direct));
  await client.connect();
  const db = sqlClient(client);
  try {
    const [{ n: hasSchema }] = (await db.query<{ n: number }>("SELECT count(*)::int AS n FROM pg_namespace WHERE nspname = 'coopasaportes'")) as [{ n: number }];
    const current = hasSchema ? Number((await db.query<{ n: string }>('SELECT count(*)::text AS n FROM coopasaportes.member'))[0]!.n) : 0;
    if (!apply) {
      log(hasSchema ? `la rama ya tiene el esquema (${current} afiliados): para reemplazarlo hace falta --aplicar --reemplazar` : 'la rama está vacía: se puede restaurar con --aplicar');
    } else {
      if (hasSchema && !replace) throw new Error(`La rama ${branch} ya tiene datos (${current} afiliados). Para borrarlos y poner los del respaldo agregue --reemplazar`);
      for (const r of GROUP_ROLES) {
        const exists = (await db.query<{ n: number }>('SELECT count(*)::int AS n FROM pg_roles WHERE rolname = $1', [r]))[0]!.n > 0;
        if (!exists) await db.exec(`CREATE ROLE ${r} NOLOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS`);
      }
      await db.exec('BEGIN');
      await db.exec('DROP SCHEMA IF EXISTS coopasaportes CASCADE; DROP TABLE IF EXISTS public.coopasaportes_schema_migrations;');
      await db.exec('COMMIT');
      if (hasSchema) log(`datos anteriores borrados (${current} afiliados)`);

      const target = await pgTarget(direct, work);
      // --no-owner: los objetos quedan del propietario de esta rama. Cada archivo en una sola transacción: o entra completo o nada.
      await runPg('pg_restore', ['--no-owner', '--single-transaction', '--exit-on-error', join(work, ...DUMP_SCHEMA.split('/'))], target);
      await runPg('pg_restore', ['--no-owner', '--single-transaction', '--exit-on-error', join(work, ...DUMP_MIGRATIONS.split('/'))], target);
      log('base cargada con pg_restore');

      // Comprobación: cada tabla con las mismas filas y la misma huella, la bitácora íntegra y con el mismo último hash.
      await db.exec(FINGERPRINT_SETTINGS);
      const now = await tableFingerprints(db);
      const diff = [...new Set([...Object.keys(m.tablas), ...Object.keys(now)])]
        .filter((t) => m.tablas[t]?.filas !== now[t]?.filas || m.tablas[t]?.huella !== now[t]?.huella);
      const fin = await financialSummary(db, true);
      if (diff.length) { failed = true; console.error(`[${branch}] ATENCIÓN: ${diff.length} tablas no quedaron iguales: ${diff.join(', ')}`); }
      else log(`las ${Object.keys(now).length} tablas quedaron idénticas al respaldo (filas y huella)`);
      if (fin.bitacora.problemas) { failed = true; console.error(`[${branch}] ATENCIÓN: audit_verify encontró ${fin.bitacora.problemas} problemas en la bitácora`); }
      else if (fin.bitacora.ultimo_hash !== m.bitacora.ultimo_hash) { failed = true; console.error(`[${branch}] ATENCIÓN: el último hash de la bitácora no es el del respaldo`); }
      else log(`bitácora íntegra (${fin.bitacora.eventos} eventos, mismo último hash)`);
      if (fin.contabilidad.debe !== m.contabilidad.debe || fin.contabilidad.haber !== m.contabilidad.haber) { failed = true; console.error(`[${branch}] ATENCIÓN: los totales de la contabilidad no son los del respaldo`); }
      else log(`contabilidad igual al respaldo (debe = haber = ${fin.contabilidad.debe})`);
    }
  } finally {
    await client.end();
  }

  // Adjuntos: se compara cada uno con lo que hay en Hostinger (por su huella) y, con --subir-adjuntos, se suben los que falten.
  const blobFiles = Object.keys(m.archivos).filter((f) => f.startsWith(BLOB_DIR));
  if (!blobs) log(`adjuntos: no se revisaron (faltan HOSTINGER_STORAGE_URL y HOSTINGER_STORAGE_TOKEN); el respaldo trae ${blobFiles.length}`);
  else {
    let ok = 0;
    let fixed = 0;
    const need: string[] = [];
    for (const f of blobFiles) {
      const path = f.slice(BLOB_DIR.length);
      const cur = await blobs.get(path).catch(() => null);
      const curSha = cur ? createHash('sha256').update(HostingerBlobs.decode(path, cur)).digest('hex') : null;
      if (curSha === m.archivos[f]!.sha256) { ok++; continue; }
      if (!uploadBlobs) { need.push(path); continue; }
      const bytes = await readFile(join(work, ...f.split('/')));
      const type = cur?.slice(5, cur.indexOf(';')) || contentType(path);
      await blobs.put(path, `data:${type};base64,${bytes.toString('base64')}`);
      fixed++;
    }
    log(`adjuntos: ${ok} ya estaban en Hostinger${uploadBlobs ? `, ${fixed} subidos` : need.length ? `, ${need.length} faltan o son distintos (agregue --subir-adjuntos)` : ''}`);
  }

  // Claves de los datos personales.
  const keys = await readFile(join(work, ...KEYS.split('/')), 'utf8');
  const backupKey = /^PII_KEY="([^"]*)"/m.exec(keys)?.[1];
  if (env.PII_KEY && backupKey && env.PII_KEY !== backupKey) console.error(`[${branch}] ATENCIÓN: PII_KEY de esta rama no es la del respaldo: la API debe usar las claves del respaldo (--guardar-claves-en) o no podrá leer los datos personales`);
  if (keysOut) { await writeFile(keysOut, keys, { encoding: 'utf8', mode: 0o600, flag: 'wx' }); log(`claves de los datos personales guardadas en ${keysOut} (póngalas en Vercel si cambiaron y luego borre ese archivo)`); }

  if (apply) {
    log('siguiente paso: volver a desplegar la API en Vercel para renovar su caché');
    if (pending.length) log(`el código tiene migraciones más nuevas que el respaldo (${pending.join(', ')}): aplíquelas con aplicar.ts`);
  } else {
    log('ensayo: no se cambió nada (use --aplicar para restaurar)');
  }
} finally {
  await rm(work, { recursive: true, force: true });
}
if (failed) process.exitCode = 1;

function contentType(path: string): string {
  const ext = path.slice(path.lastIndexOf('.')).toLowerCase();
  return ({ '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.png': 'image/png', '.webp': 'image/webp', '.pdf': 'application/pdf' } as Record<string, string>)[ext] ?? 'application/octet-stream';
}
