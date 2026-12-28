/**
 * pg_dump y pg_restore (herramientas de cliente de PostgreSQL, de la misma versión mayor que el servidor de Neon o más nueva).
 * La contraseña viaja en PGPASSWORD, nunca en la línea de comandos (se vería en la lista de procesos). TLS con verificación
 * del certificado y del nombre del servidor contra las raíces de Node, escritas en un archivo temporal: así funciona igual en
 * Windows (donde OpenSSL de PostgreSQL no conoce el almacén del sistema) y en Linux.
 */
import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { rootCertificates } from 'node:tls';

/** Carpeta de pg_dump: PG_BIN, o la instalación de PostgreSQL 18 en Windows, o el PATH. */
export function pgBin(tool: 'pg_dump' | 'pg_restore'): string {
  const exe = process.platform === 'win32' ? `${tool}.exe` : tool;
  const dirs = [process.env.PG_BIN, process.platform === 'win32' ? 'C:\\Program Files\\PostgreSQL\\18\\bin' : undefined].filter(Boolean) as string[];
  for (const d of dirs) if (existsSync(join(d, exe))) return join(d, exe);
  return exe;
}

export interface PgTarget { dbname: string; password: string }

/** Separa la contraseña de la URL y fuerza TLS verify-full con las raíces de Node. */
export async function pgTarget(url: string, workDir: string): Promise<PgTarget> {
  const ca = join(workDir, 'raices-tls.pem');
  if (!existsSync(ca)) await writeFile(ca, rootCertificates.join('\n'));
  const u = new URL(url);
  const password = decodeURIComponent(u.password);
  u.password = '';
  u.searchParams.set('sslmode', 'verify-full');
  u.searchParams.set('sslrootcert', ca);
  return { dbname: u.toString(), password };
}

/** Ejecuta la herramienta; devuelve su salida estándar. Si falla, el error lleva las últimas líneas de su salida de error. */
export function runPg(tool: 'pg_dump' | 'pg_restore', args: string[], target: PgTarget): Promise<string> {
  return new Promise((resolve, reject) => {
    const child = spawn(pgBin(tool), [...args, '--no-password', `--dbname=${target.dbname}`], {
      env: { ...process.env, PGPASSWORD: target.password, PGAPPNAME: 'coopasaportes-respaldo', PGCONNECT_TIMEOUT: '30' },
      stdio: ['ignore', 'pipe', 'pipe'],
      windowsHide: true});
    let out = '';
    let err = '';
    child.stdout.on('data', (d: Buffer) => { out += d.toString(); });
    child.stderr.on('data', (d: Buffer) => { err += d.toString(); });
    child.on('error', (e) => reject(new Error(`No se pudo ejecutar ${tool} (${e.message}). Instale las herramientas de cliente de PostgreSQL 18 o defina PG_BIN.`)));
    child.on('close', (code) => {
      if (code === 0) resolve(out);
      else reject(new Error(`${tool} terminó con código ${code}:\n${err.trim().split('\n').slice(-15).join('\n')}`));
    });
  });
}

export async function pgVersion(tool: 'pg_dump' | 'pg_restore'): Promise<string> {
  return new Promise((resolve, reject) => {
    const child = spawn(pgBin(tool), ['--version'], { stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
    let out = '';
    child.stdout.on('data', (d: Buffer) => { out += d.toString(); });
    child.on('error', (e) => reject(new Error(`No se encontró ${tool} (${e.message}). Instale las herramientas de cliente de PostgreSQL 18 o defina PG_BIN.`)));
    child.on('close', () => resolve(out.trim()));
  });
}
