/**
 * Autoriza una vez el respaldo nocturno a guardar archivos en el Google Drive del usuario (docs/seguridad/RESPALDOS.md).
 *   cd apps/api && npx tsx --env-file=../../.env.respaldo src/db/drive-autorizar.ts --guardar-en ../../.env.respaldo
 * Necesita GOOGLE_CLIENT_ID y GOOGLE_CLIENT_SECRET (cliente OAuth «App de escritorio» de su proyecto de Google Cloud).
 * Abre el navegador; al aceptar, guarda GOOGLE_REFRESH_TOKEN en el archivo indicado (no lo imprime) y prueba la carpeta.
 * Permiso pedido: drive.file (solo los archivos que crea esta aplicación; no ve el resto de su Drive).
 */
import { createHash, randomBytes } from 'node:crypto';
import { exec } from 'node:child_process';
import { createServer } from 'node:http';
import { readFile, writeFile } from 'node:fs/promises';
import type { AddressInfo } from 'node:net';
import { DRIVE_SCOPE, Drive } from './respaldo/drive.js';

const arg = (name: string): string | undefined => {
  const i = process.argv.indexOf(name);
  return i >= 0 ? process.argv[i + 1] : undefined;
};
const clientId = process.env.GOOGLE_CLIENT_ID;
const clientSecret = process.env.GOOGLE_CLIENT_SECRET;
const out = arg('--guardar-en');
if (!clientId || !clientSecret) throw new Error('Faltan GOOGLE_CLIENT_ID y GOOGLE_CLIENT_SECRET (cliente OAuth de tipo «App de escritorio»)');
if (!out) throw new Error('Falta --guardar-en <archivo .env secreto>');

const verifier = randomBytes(32).toString('base64url');
const challenge = createHash('sha256').update(verifier).digest('base64url');
const state = randomBytes(16).toString('base64url');

const code = await new Promise<{ code: string; redirect: string }>((resolve, reject) => {
  const server = createServer((req, res) => {
    const u = new URL(req.url ?? '/', 'http://127.0.0.1');
    if (u.pathname !== '/') { res.writeHead(404).end(); return; }
    const ok = u.searchParams.get('state') === state && u.searchParams.get('code');
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' })
      .end(ok ? '<p>Listo. Ya puede cerrar esta ventana y volver a la terminal.</p>' : '<p>No se autorizó. Vuelva a la terminal.</p>');
    server.close();
    if (ok) resolve({ code: u.searchParams.get('code')!, redirect: `http://127.0.0.1:${(server.address() as AddressInfo | null)?.port ?? port}` });
    else reject(new Error(`Google no autorizó: ${u.searchParams.get('error') ?? 'respuesta inesperada'}`));
  });
  let port = 0;
  server.listen(0, '127.0.0.1', () => {
    port = (server.address() as AddressInfo).port;
    const url = `https://accounts.google.com/o/oauth2/v2/auth?${new URLSearchParams({
      client_id: clientId, redirect_uri: `http://127.0.0.1:${port}`, response_type: 'code', scope: DRIVE_SCOPE,
      access_type: 'offline', prompt: 'consent', state, code_challenge: challenge, code_challenge_method: 'S256'})}`;
    console.log('Se abrirá el navegador para que autorice el acceso a su Google Drive. Si no se abre, copie esta dirección:');
    console.log(url);
    exec(process.platform === 'win32' ? `start "" "${url}"` : process.platform === 'darwin' ? `open "${url}"` : `xdg-open "${url}"`);
  });
  setTimeout(() => { server.close(); reject(new Error('Pasaron 5 minutos sin autorizar')); }, 300_000).unref();
});

const res = await fetch('https://oauth2.googleapis.com/token', {
  method: 'POST',
  headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
  body: new URLSearchParams({ client_id: clientId, client_secret: clientSecret, code: code.code, code_verifier: verifier, grant_type: 'authorization_code', redirect_uri: code.redirect })});
const j = (await res.json()) as { refresh_token?: string; error?: string; error_description?: string };
if (!res.ok || !j.refresh_token) throw new Error(`Google no entregó la autorización: ${j.error ?? res.status} ${j.error_description ?? ''}`);

const line = `GOOGLE_REFRESH_TOKEN="${j.refresh_token}"`;
const prev = await readFile(out, 'utf8').catch(() => '');
await writeFile(out, /^GOOGLE_REFRESH_TOKEN=.*$/m.test(prev) ? prev.replace(/^GOOGLE_REFRESH_TOKEN=.*$/m, line) : `${prev.replace(/\n?$/, '\n')}${line}\n`);
console.log(`Autorización guardada en ${out} (GOOGLE_REFRESH_TOKEN).`);

const drive = new Drive({ clientId, clientSecret, refreshToken: j.refresh_token });
const folder = process.env.RESPALDO_CARPETA_DRIVE || 'coopasaportes respaldos';
await drive.ensureFolder(folder);
console.log(`Prueba correcta: la carpeta «${folder}» está lista en su Google Drive.`);
