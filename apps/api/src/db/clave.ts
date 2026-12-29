/**
 * Restablece la contraseña de un usuario del personal cuando nadie con permiso de administrar usuarios puede entrar.
 * Genera una contraseña temporal aleatoria, la guarda en un archivo (no la imprime) y obliga a cambiarla al entrar.
 *   cd apps/api && npx tsx --env-file=../../.env.neon.ensayo src/db/clave.ts --usuario <nombre> --guardar-en <archivo>            (ensaya y deshace)
 *   cd apps/api && npx tsx --env-file=../../.env.neon.ensayo src/db/clave.ts --usuario <nombre> --guardar-en <archivo> --aplicar
 * En main exige además --confirmo-main y un ensayo previo en otra rama (CLAUDE.md). Corre como propietario y en una sola
 * transacción; el disparador de app_user revoca las sesiones abiertas del usuario y el cambio queda en row_history (sin
 * usuario de la aplicación, porque no hay sesión). No toca el límite de intentos: si el usuario está bloqueado, espera a
 * que venza la ventana (15 minutos por omisión).
 */
import { randomInt } from 'node:crypto';
import { writeFileSync } from 'node:fs';
import pg from 'pg';
import { hashPassword, passwordPolicyError } from '../auth/password.js';
import { neonClientConfig, sqlClient } from './neon.js';

const arg = (name: string): string | undefined => {
  const i = process.argv.indexOf(name);
  return i >= 0 ? process.argv[i + 1] : undefined;
};
const branch = process.env.NEON_BRANCH;
const direct = process.env.DATABASE_URL_UNPOOLED;
const username = arg('--usuario')?.trim();
const outFile = arg('--guardar-en');
const apply = process.argv.includes('--aplicar');
if (!branch) throw new Error('Falta NEON_BRANCH');
if (!direct) throw new Error('Falta DATABASE_URL_UNPOOLED (conexión directa del propietario)');
if (!username) throw new Error('Falta --usuario <nombre>');
if (apply && !outFile) throw new Error('Con --aplicar hace falta --guardar-en <archivo> para entregar la contraseña temporal');
if ((branch === 'main' || branch === 'production') && apply && !process.argv.includes('--confirmo-main')) throw new Error(`NEON_BRANCH=${branch}: cambiar producción exige --confirmo-main`);

/** 14 caracteres sin los que se confunden al copiarlos (0/O, 1/l/I); con letras y números garantizados. */
function temporal(): string {
  const letras = 'ABCDEFGHJKMNPQRSTUVWXYZabcdefghjkmnpqrstuvwxyz';
  const digitos = '23456789';
  const todos = letras + digitos;
  const pick = (s: string) => s[randomInt(s.length)]!;
  const chars = [pick(letras), pick(digitos), ...Array.from({ length: 12 }, () => pick(todos))];
  for (let i = chars.length - 1; i > 0; i--) {
    const j = randomInt(i + 1);
    [chars[i], chars[j]] = [chars[j]!, chars[i]!];
  }
  const p = chars.join('');
  const err = passwordPolicyError(p);
  if (err) throw new Error(err);
  return p;
}

type User = { id: string; username: string; role: string; active: boolean; must_change_password: boolean; sesiones: number };
const show = (u: User) => `${u.username} · rol ${u.role} · activo=${u.active} · debe cambiar contraseña=${u.must_change_password} · sesiones abiertas=${u.sesiones}`;

const password = temporal();
const hash = await hashPassword(password);
const client = new pg.Client(neonClientConfig(direct));
await client.connect();
try {
  const db = sqlClient(client);
  await db.exec('BEGIN');
  const q = `SELECT u.id, u.username, u.role, u.active, u.must_change_password,
               (SELECT count(*)::int FROM coopasaportes.user_session s WHERE s.user_id = u.id AND s.revoked_at IS NULL) AS sesiones
             FROM coopasaportes.app_user u WHERE lower(u.username) = lower($1)`;
  const [before] = await db.query<User>(q, [username]);
  if (!before) throw new Error(`[${branch}] no existe el usuario «${username}»`);
  if (!before.active) throw new Error(`[${branch}] el usuario «${before.username}» está inactivo: este script no lo reactiva`);
  if (before.role === 'SISTEMA' || before.role === 'SOCIO') throw new Error(`[${branch}] «${before.username}» tiene rol ${before.role}: este script es solo para el personal`);
  await db.query('UPDATE coopasaportes.app_user SET password_hash = $2, password_changed_at = now(), must_change_password = true WHERE id = $1', [before.id, hash]);
  const [after] = await db.query<User>(q, [username]);
  if (apply) writeFileSync(outFile!, `${password}\n`, { encoding: 'utf8', mode: 0o600, flag: 'wx' });
  await db.exec(apply ? 'COMMIT' : 'ROLLBACK');
  console.log(`[${branch}] antes:   ${show(before)}`);
  console.log(`[${branch}] después: ${show(after!)}`);
  console.log(apply
    ? `[${branch}] aplicado. La contraseña temporal está en ${outFile}; al entrar el sistema pedirá cambiarla. Borre ese archivo después.`
    : `[${branch}] ensayo: no se guardó nada (use --aplicar --guardar-en <archivo>).`);
} catch (e) {
  await client.query('ROLLBACK').catch(() => undefined);
  throw e;
} finally {
  await client.end();
}
