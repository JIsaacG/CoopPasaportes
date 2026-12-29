/**
 * Aplica las migraciones en una rama de Neon y crea el login de la API.
 *   npx tsx --env-file=../../.env.neon.pruebas src/db/aplicar.ts --guardar-en ../../.env.neon.pruebas
 *
 * Usa DATABASE_URL_UNPOOLED (las migraciones no pasan por el pooler) con TLS verify-full. Se niega con NEON_BRANCH=main salvo
 * con --confirmo-main: producción se migra solo después de probar en una rama y con confirmación (docs/seguridad/BASE_DE_DATOS.md §4).
 * Con --guardar-en, escribe DATABASE_URL_APP (pooler + login de la API) en ese archivo; la contraseña no se imprime.
 * Con --respaldo-en, crea (o renueva la contraseña de) el login de solo lectura del respaldo nocturno y escribe
 * RESPALDO_DATABASE_URL (conexión directa) en ese archivo (docs/seguridad/RESPALDOS.md).
 */
import { readFile, writeFile } from 'node:fs/promises';
import pg from 'pg';
import { migrate } from './migrate.js';
import { appPooledUrl, backupDirectUrl, ensureAppLogin, ensureBackupLogin, neonClientConfig, sqlClient } from './neon.js';

const branch = process.env.NEON_BRANCH;
const direct = process.env.DATABASE_URL_UNPOOLED;
const pooled = process.env.DATABASE_URL;
if (!direct || !pooled) throw new Error('Faltan DATABASE_URL y DATABASE_URL_UNPOOLED (cargue el .env de la rama con --env-file)');
if (!branch) throw new Error('Falta NEON_BRANCH');
if ((branch === 'main' || branch === 'production') && !process.argv.includes('--confirmo-main')) throw new Error(`NEON_BRANCH=${branch}: migrar producción exige --confirmo-main (y haberlo probado antes en una rama)`);
const outIdx = process.argv.indexOf('--guardar-en');
const out = outIdx > 0 ? process.argv[outIdx + 1] : undefined;
const bkIdx = process.argv.indexOf('--respaldo-en');
const backupOut = bkIdx > 0 ? process.argv[bkIdx + 1] : undefined;

/** Pone (o reemplaza) la línea NAME="valor" en un archivo .env sin tocar las demás. */
async function setEnvLine(file: string, name: string, value: string): Promise<void> {
  const line = `${name}="${value}"`;
  const re = new RegExp(`^${name}=.*$`, 'm');
  const prev = await readFile(file, 'utf8').catch(() => '');
  await writeFile(file, re.test(prev) ? prev.replace(re, line) : `${prev.replace(/\n?$/, '\n')}${line}\n`);
}

const client = new pg.Client(neonClientConfig(direct));
await client.connect();
try {
  const db = sqlClient(client);
  const done = await migrate(db);
  console.log(`[${branch}] migraciones aplicadas: ${done.length ? done.join(', ') : 'ninguna (ya estaban)'}`);
  if (out) {
    const password = await ensureAppLogin(db);
    await setEnvLine(out, 'DATABASE_URL_APP', appPooledUrl(pooled, password));
    console.log(`[${branch}] login de la API listo; DATABASE_URL_APP guardada en ${out}`);
  }
  if (backupOut) {
    const password = await ensureBackupLogin(db);
    await setEnvLine(backupOut, 'RESPALDO_DATABASE_URL', backupDirectUrl(direct, password));
    console.log(`[${branch}] login del respaldo listo (solo lectura); RESPALDO_DATABASE_URL guardada en ${backupOut}`);
  }
} finally {
  await client.end();
}
