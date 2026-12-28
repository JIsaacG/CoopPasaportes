/**
 * Google Drive del usuario para los respaldos (API v3 por HTTP, sin dependencias). Permiso drive.file: la aplicación solo
 * ve y borra los archivos y la carpeta que ella misma creó; el resto del Drive no le es visible.
 * Credenciales: GOOGLE_CLIENT_ID y GOOGLE_CLIENT_SECRET (cliente OAuth «App de escritorio» del proyecto de Google Cloud del
 * usuario) y GOOGLE_REFRESH_TOKEN (lo obtiene una vez drive-autorizar.ts). Nunca se imprimen.
 */
import { open, stat } from 'node:fs/promises';
import { BACKUP_NAME_RE } from './formato.js';

export const DRIVE_SCOPE = 'https://www.googleapis.com/auth/drive.file';
const TOKEN_URL = 'https://oauth2.googleapis.com/token';
const API = 'https://www.googleapis.com/drive/v3';
const UPLOAD = 'https://www.googleapis.com/upload/drive/v3/files';
const FOLDER_MIME = 'application/vnd.google-apps.folder';
/** Múltiplo de 256 KiB, como pide la subida reanudable. */
const CHUNK = 32 * 256 * 1024;

export interface DriveCreds { clientId: string; clientSecret: string; refreshToken: string }
export interface DriveFile { id: string; name: string; size?: string; md5Checksum?: string; createdTime?: string }

export function driveCredsFromEnv(env: NodeJS.ProcessEnv = process.env): DriveCreds {
  const clientId = env.GOOGLE_CLIENT_ID;
  const clientSecret = env.GOOGLE_CLIENT_SECRET;
  const refreshToken = env.GOOGLE_REFRESH_TOKEN;
  if (!clientId || !clientSecret || !refreshToken) throw new Error('Para subir a Google Drive faltan GOOGLE_CLIENT_ID, GOOGLE_CLIENT_SECRET y GOOGLE_REFRESH_TOKEN (vea drive-autorizar.ts)');
  return { clientId, clientSecret, refreshToken };
}

/** El mensaje de error de Google, sin tokens (sus respuestas de error no los incluyen). */
async function googleError(what: string, res: Response): Promise<Error> {
  let detail = '';
  try {
    const j = (await res.json()) as { error?: string | { message?: string }; error_description?: string };
    detail = typeof j.error === 'string' ? `${j.error}${j.error_description ? `: ${j.error_description}` : ''}` : j.error?.message ?? '';
  } catch { /* sin cuerpo JSON */ }
  const hint = /invalid_grant/.test(detail) ? ' — la autorización venció o se revocó: vuelva a correr drive-autorizar.ts y actualice GOOGLE_REFRESH_TOKEN' : '';
  return new Error(`Google Drive (${what}): ${res.status} ${detail}${hint}`.trim());
}

export class Drive {
  private token: string | null = null;

  constructor(private readonly creds: DriveCreds, private readonly fetchImpl: typeof fetch = fetch) {}

  private async accessToken(): Promise<string> {
    if (this.token) return this.token;
    const res = await this.fetchImpl(TOKEN_URL, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ client_id: this.creds.clientId, client_secret: this.creds.clientSecret, refresh_token: this.creds.refreshToken, grant_type: 'refresh_token' })});
    if (!res.ok) throw await googleError('autorización', res);
    this.token = ((await res.json()) as { access_token: string }).access_token;
    return this.token;
  }

  private async call(what: string, url: string, init: RequestInit = {}): Promise<Response> {
    const res = await this.fetchImpl(url, { ...init, headers: { ...(init.headers as Record<string, string>), Authorization: `Bearer ${await this.accessToken()}` } });
    if (!res.ok && res.status !== 308) throw await googleError(what, res);
    return res;
  }

  /** La carpeta de los respaldos (la crea la primera vez). */
  async ensureFolder(name: string): Promise<string> {
    const q = `name = '${name.replace(/['\\]/g, '\\$&')}' and mimeType = '${FOLDER_MIME}' and trashed = false`;
    const res = await this.call('buscar carpeta', `${API}/files?${new URLSearchParams({ q, fields: 'files(id)', spaces: 'drive' })}`);
    const found = ((await res.json()) as { files: { id: string }[] }).files[0];
    if (found) return found.id;
    const created = await this.call('crear carpeta', `${API}/files?fields=id`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ name, mimeType: FOLDER_MIME })});
    return ((await created.json()) as { id: string }).id;
  }

  async list(folderId: string): Promise<DriveFile[]> {
    const out: DriveFile[] = [];
    let pageToken: string | undefined;
    do {
      const p = new URLSearchParams({ q: `'${folderId}' in parents and trashed = false`, fields: 'nextPageToken, files(id, name, size, md5Checksum, createdTime)', pageSize: '1000', spaces: 'drive' });
      if (pageToken) p.set('pageToken', pageToken);
      const j = (await (await this.call('listar', `${API}/files?${p}`)).json()) as { files: DriveFile[]; nextPageToken?: string };
      out.push(...j.files);
      pageToken = j.nextPageToken;
    } while (pageToken);
    return out;
  }

  /** Subida reanudable por partes; si una parte falla, pregunta hasta dónde llegó y sigue desde ahí. */
  async upload(folderId: string, name: string, path: string): Promise<DriveFile> {
    const size = (await stat(path)).size;
    const start = await this.call('iniciar subida', `${UPLOAD}?uploadType=resumable&fields=id,name,size,md5Checksum`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json; charset=UTF-8', 'X-Upload-Content-Type': 'application/zip', 'X-Upload-Content-Length': String(size) },
      body: JSON.stringify({ name, parents: [folderId], mimeType: 'application/zip' })});
    const session = start.headers.get('location');
    if (!session) throw new Error('Google Drive no devolvió la dirección de la subida');
    const fh = await open(path, 'r');
    try {
      let offset = 0;
      let failures = 0;
      for (;;) {
        const len = Math.min(CHUNK, size - offset);
        const buf = Buffer.alloc(len);
        if (len) await fh.read(buf, 0, len, offset);
        let res: Response;
        try {
          res = await this.fetchImpl(session, {
            method: 'PUT',
            redirect: 'manual',
            headers: { 'Content-Range': size === 0 ? 'bytes */0' : `bytes ${offset}-${offset + len - 1}/${size}` },
            body: buf});
        } catch (e) {
          if (++failures > 5) throw e;
          offset = await this.resumeOffset(session, size);
          continue;
        }
        if (res.status === 308) {
          const range = res.headers.get('range');
          offset = range ? Number(range.split('-')[1]) + 1 : 0;
          failures = 0;
          continue;
        }
        if (res.ok) return (await res.json()) as DriveFile;
        if (res.status >= 500 && ++failures <= 5) { offset = await this.resumeOffset(session, size); continue; }
        throw await googleError('subir', res);
      }
    } finally {
      await fh.close();
    }
  }

  private async resumeOffset(session: string, size: number): Promise<number> {
    await new Promise((r) => setTimeout(r, 2000));
    const res = await this.fetchImpl(session, { method: 'PUT', redirect: 'manual', headers: { 'Content-Range': `bytes */${size}` }, body: new Uint8Array(0) });
    if (res.status !== 308) throw await googleError('reanudar subida', res);
    const range = res.headers.get('range');
    return range ? Number(range.split('-')[1]) + 1 : 0;
  }

  async remove(id: string): Promise<void> {
    await this.call('borrar', `${API}/files/${encodeURIComponent(id)}`, { method: 'DELETE' });
  }
}

/**
 * Qué respaldos se quedan: los de los últimos `daily` días con respaldo y el primero de cada uno de los últimos `monthly`
 * meses (contando el actual). Los archivos que no tienen el nombre de un respaldo nunca se tocan. Si hay dos del mismo día
 * (se corrió dos veces), se queda el más reciente.
 */
export function retentionPlan(files: DriveFile[], today: string, daily = 7, monthly = 12): { keep: DriveFile[]; remove: DriveFile[] } {
  const ours = files.filter((f) => BACKUP_NAME_RE.test(f.name));
  const byDate = new Map<string, DriveFile[]>();
  for (const f of ours) {
    const d = BACKUP_NAME_RE.exec(f.name)![1]!;
    byDate.set(d, [...(byDate.get(d) ?? []), f]);
  }
  const dates = [...byDate.keys()].sort().reverse();
  const keepDates = new Set(dates.slice(0, daily));
  const [y, m] = today.split('-').map(Number) as [number, number];
  const months = new Set(Array.from({ length: monthly }, (_, i) => {
    const t = y * 12 + (m - 1) - i;
    return `${Math.floor(t / 12)}-${String((t % 12) + 1).padStart(2, '0')}`;
  }));
  const firstOfMonth = new Map<string, string>();
  for (const d of [...dates].sort()) if (!firstOfMonth.has(d.slice(0, 7))) firstOfMonth.set(d.slice(0, 7), d);
  for (const [month, d] of firstOfMonth) if (months.has(month)) keepDates.add(d);

  const keep: DriveFile[] = [];
  const remove: DriveFile[] = [];
  for (const [d, list] of byDate) {
    const sorted = [...list].sort((a, b) => (b.createdTime ?? '').localeCompare(a.createdTime ?? ''));
    if (keepDates.has(d)) { keep.push(sorted[0]!); remove.push(...sorted.slice(1)); } else remove.push(...sorted);
  }
  return { keep, remove };
}
