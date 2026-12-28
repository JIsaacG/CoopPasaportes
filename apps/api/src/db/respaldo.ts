/**
 * Respaldo completo y cifrado de una rama de Neon y de sus adjuntos (requisito 9; procedimiento en docs/seguridad/RESPALDOS.md).
 * Cada noche lo corre GitHub Actions (.github/workflows/respaldo.yml) y lo sube a Google Drive; también se corre a mano:
 *   cd apps/api && npx tsx --env-file=../../.env.neon --env-file=../../.env.respaldo src/db/respaldo.ts --salida <carpeta>
 *   ... src/db/respaldo.ts --drive              (lo sube a Google Drive y aplica la retención: 7 diarios + 1 por mes, 12 meses)
 *
 * Variables: NEON_BRANCH; RESPALDO_DATABASE_URL (login de solo lectura del respaldo, conexión directa: aplicar.ts --respaldo-en);
 * HOSTINGER_STORAGE_URL y HOSTINGER_STORAGE_TOKEN (y BLOB_PREFIX si la rama la usa); PII_KEY, PII_INDEX_KEY y PII_KEY_VERSION
 * (van dentro del respaldo cifrado, decisión del usuario del 19-nov-2026); RESPALDO_CLAVE (contraseña del archivo, 20+
 * caracteres); para --drive, GOOGLE_CLIENT_ID, GOOGLE_CLIENT_SECRET, GOOGLE_REFRESH_TOKEN y opcional RESPALDO_CARPETA_DRIVE.
 *
 * Solo lee: la base con un login de solo lectura y los adjuntos con GET. La base se copia con una sola instantánea (pg_dump
 * --snapshot), así los conteos y huellas del manifiesto son exactamente los de la copia. Imprime solo conteos, nunca datos.
 * Termina con código 1 si falta un adjunto, si una huella no coincide, si la bitácora o la contabilidad tienen problemas:
 * el archivo igual se guarda (es lo mejor que hay), pero GitHub avisa por correo de la falla.
 */
import { mkdtemp, rename, rm, mkdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import pg from 'pg';
import { HostingerBlobs } from '../store/hostinger.js';
import { HostingerBlobStore, PrefixedBlobStore, type BlobStore } from '../store/blobs.js';
import { neonClientConfig, sqlClient } from './neon.js';
import { Drive, driveCredsFromEnv, retentionPlan } from './respaldo/drive.js';
import {
  BLOB_DIR, DUMP_MIGRATIONS, DUMP_SCHEMA, FINGERPRINT_SETTINGS, FORMATO, InnerZip, KEYS, backupName, blobInventory, checkPassword,
  fechaTegucigalpa, fileHash, financialSummary, leemeText, sha256Hex, tableFingerprints, writeOuterZip, type Manifest} from './respaldo/formato.js';
import { pgTarget, pgVersion, runPg } from './respaldo/pgtools.js';

const arg = (name: string): string | undefined => {
  const i = process.argv.indexOf(name);
  return i >= 0 ? process.argv[i + 1] : undefined;
};
const env = process.env;
const branch = env.NEON_BRANCH;
const url = env.RESPALDO_DATABASE_URL;
const outDir = arg('--salida');
const toDrive = process.argv.includes('--drive');
if (!branch) throw new Error('Falta NEON_BRANCH');
if (!url) throw new Error('Falta RESPALDO_DATABASE_URL (login de solo lectura del respaldo; se crea con aplicar.ts --respaldo-en)');
if (/\/\/(neondb_owner|coopasaportes_api)[:@]/.test(url)) throw new Error('RESPALDO_DATABASE_URL debe usar el login del respaldo (solo lectura), no el propietario ni la API');
if (!outDir && !toDrive) throw new Error('Indique --salida <carpeta>, --drive o ambos');
if (!env.HOSTINGER_STORAGE_URL || !env.HOSTINGER_STORAGE_TOKEN) throw new Error('Faltan HOSTINGER_STORAGE_URL y HOSTINGER_STORAGE_TOKEN (los adjuntos son parte del respaldo)');
if (!env.PII_KEY || !env.PII_INDEX_KEY) throw new Error('Faltan PII_KEY y PII_INDEX_KEY: sin ellas la copia no podría leer los datos personales');
const password = checkPassword(env.RESPALDO_CLAVE);
const drive = toDrive ? new Drive(driveCredsFromEnv(env)) : null;

const blobs: BlobStore = (() => {
  const base = new HostingerBlobStore(new HostingerBlobs({ url: env.HOSTINGER_STORAGE_URL!, token: env.HOSTINGER_STORAGE_TOKEN!, timeoutMs: 60_000 }));
  return env.BLOB_PREFIX ? new PrefixedBlobStore(base, env.BLOB_PREFIX) : base;
})();

const fecha = fechaTegucigalpa();
const name = backupName(fecha);
const work = await mkdtemp(join(tmpdir(), 'coopasaportes-respaldo-'));
const log = (s: string) => console.log(`[${branch}] ${s}`);
let failed = false;

try {
  const target = await pgTarget(url, work);
  const dumpVersion = await pgVersion('pg_dump');
  const client = new pg.Client(neonClientConfig(url));
  await client.connect();
  const db = sqlClient(client);
  let manifest: Omit<Manifest, 'adjuntos' | 'archivos' | 'claves'>;
  let inventory: { path: string; sha256: string }[];
  try {
    await db.exec(FINGERPRINT_SETTINGS);
    await db.exec('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY');
    const [{ snap }] = (await db.query<{ snap: string }>('SELECT pg_export_snapshot() AS snap')) as [{ snap: string }];
    const [{ v }] = (await db.query<{ v: string }>("SELECT current_setting('server_version') AS v")) as [{ v: string }];
    const migraciones = (await db.query<{ version: string }>('SELECT version FROM public.coopasaportes_schema_migrations ORDER BY version')).map((r) => r.version);
    const tablas = await tableFingerprints(db);
    let summary: Awaited<ReturnType<typeof financialSummary>>;
    try {
      await db.exec('SAVEPOINT verificar');
      summary = await financialSummary(db, true);
    } catch {
      // Sin permiso para audit_verify (base anterior a 0012): se respalda igual, sin la verificación de la cadena.
      await db.exec('ROLLBACK TO SAVEPOINT verificar');
      summary = await financialSummary(db, false);
    }
    inventory = await blobInventory(db);
    manifest = { formato: FORMATO, creado: new Date().toISOString(), fecha, rama: branch, servidor: v, pg_dump: dumpVersion, migraciones, tablas, ...summary };
    log(`instantánea tomada: ${Object.keys(tablas).length} tablas, ${Object.values(tablas).reduce((a, t) => a + t.filas, 0)} filas, ${inventory.length} adjuntos`);

    // Las dos copias con la misma instantánea, mientras la transacción que la exportó sigue abierta.
    await runPg('pg_dump', ['--format=custom', '--schema=coopasaportes', `--snapshot=${snap}`, `--file=${join(work, 'coopasaportes.dump')}`], target);
    await runPg('pg_dump', ['--format=custom', '--table=public.coopasaportes_schema_migrations', `--snapshot=${snap}`, `--file=${join(work, 'migraciones.dump')}`], target);
    await db.exec('COMMIT');
  } finally {
    await client.end();
  }
  log('base copiada con pg_dump');

  const inner = new InnerZip(join(work, 'contenido.zip'));
  await inner.addFile(DUMP_SCHEMA, join(work, 'coopasaportes.dump'));
  await inner.addFile(DUMP_MIGRATIONS, join(work, 'migraciones.dump'));
  await inner.addBytes(KEYS, new TextEncoder().encode([
    '# Claves de los datos personales cifrados de esta copia. Sin ellas no se leen cédulas, teléfonos ni direcciones.',
    `PII_KEY="${env.PII_KEY}"`, `PII_INDEX_KEY="${env.PII_INDEX_KEY}"`, `PII_KEY_VERSION="${env.PII_KEY_VERSION ?? '1'}"`, ''].join('\n')));

  // Adjuntos: de 4 en 4 desde Hostinger; cada uno se compara con la huella que guarda la base.
  const adjuntos: Manifest['adjuntos'] = { esperados: inventory.length, guardados: 0, bytes: 0, faltantes: [], huella_distinta: [] };
  const fetchOne = async (path: string): Promise<string | null> => {
    try { return await blobs.get(path); } catch { return await blobs.get(path); }
  };
  for (let i = 0; i < inventory.length; i += 4) {
    const batch = inventory.slice(i, i + 4);
    const got = await Promise.all(batch.map(async (b) => ({ b, data: await fetchOne(b.path).catch(() => null) })));
    for (const { b, data } of got) {
      if (!data) { adjuntos.faltantes.push(b.path); continue; }
      const bytes = HostingerBlobs.decode(b.path, data);
      if (sha256Hex(bytes) !== b.sha256) adjuntos.huella_distinta.push(b.path);
      await inner.addBytes(`${BLOB_DIR}${b.path}`, bytes);
      adjuntos.guardados++;
      adjuntos.bytes += bytes.length;
    }
  }
  log(`adjuntos: ${adjuntos.guardados} de ${adjuntos.esperados} (${(adjuntos.bytes / 1048576).toFixed(1)} MB)`);

  await inner.close({ ...manifest, adjuntos, claves: true, archivos: inner.files });
  const outPath = join(work, name);
  await writeOuterZip(outPath, join(work, 'contenido.zip'), password, leemeText(fecha));
  const { hex: md5, bytes: size } = await fileHash(outPath, 'md5');
  log(`archivo cifrado listo: ${name} (${(size / 1048576).toFixed(1)} MB)`);

  // Avisos que hacen fallar el trabajo (el archivo igual se guarda).
  const problems: string[] = [];
  if (adjuntos.faltantes.length) problems.push(`${adjuntos.faltantes.length} adjuntos no están en Hostinger`);
  if (adjuntos.huella_distinta.length) problems.push(`${adjuntos.huella_distinta.length} adjuntos no coinciden con su huella`);
  if (manifest.bitacora.problemas) problems.push(`la bitácora tiene ${manifest.bitacora.problemas} problemas (audit_verify)`);
  if (manifest.bitacora.problemas === null) problems.push('no se pudo verificar la cadena de la bitácora (falta la migración 0012)');
  if (manifest.contabilidad.debe !== manifest.contabilidad.haber) problems.push('la contabilidad no cuadra (debe ≠ haber)');

  if (drive) {
    const folderId = await drive.ensureFolder(env.RESPALDO_CARPETA_DRIVE || 'coopasaportes respaldos');
    const before = await drive.list(folderId);
    const up = await drive.upload(folderId, name, outPath);
    if (up.md5Checksum !== md5 || Number(up.size) !== size) throw new Error('Google Drive recibió un archivo distinto del que se subió (MD5 o tamaño no coinciden)');
    log(`subido a Google Drive y verificado (MD5)`);
    const plan = retentionPlan([...before, up], fecha);
    for (const f of plan.remove) await drive.remove(f.id);
    log(`retención: se guardan ${plan.keep.length} respaldos; se borraron ${plan.remove.length}`);
  }
  if (outDir) {
    await mkdir(resolve(outDir), { recursive: true });
    await rename(outPath, join(resolve(outDir), name)).catch(async () => {
      // Otra unidad (p. ej. la de Google Drive para escritorio): copiar y borrar.
      const { copyFile } = await import('node:fs/promises');
      await copyFile(outPath, join(resolve(outDir), name));
    });
    log(`guardado en ${join(resolve(outDir), name)}`);
  }

  if (problems.length) {
    failed = true;
    for (const p of problems) console.error(`[${branch}] ATENCIÓN: ${p}`);
  } else {
    log('respaldo completo: base, adjuntos y claves, todo verificado');
  }
} finally {
  await rm(work, { recursive: true, force: true });
}
if (failed) process.exitCode = 1;
