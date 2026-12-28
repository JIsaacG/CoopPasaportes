import { assertSafePath, ConflictError, isBlobPath, type CommitArgs, type DataStore, type Snapshot } from './types.js';

export interface HostingerBlobOptions {
  /** URL del script infra/hostinger-archivos/index.php, p. ej. https://corestructhn.com/archivos/ */
  url: string;
  token: string;
  fetchImpl?: typeof fetch;
  timeoutMs?: number;
}

const DATA_URL = /^data:([a-z]+\/[a-z0-9.+-]+);base64,([A-Za-z0-9+/]+={0,2})$/;

/** Cliente del almacén privado de adjuntos en Hostinger. Guarda los bytes reales; la API sigue trabajando con data URLs. */
export class HostingerBlobs {
  private readonly fetchImpl: typeof fetch;
  private readonly timeoutMs: number;

  constructor(private readonly o: HostingerBlobOptions) {
    this.fetchImpl = o.fetchImpl ?? fetch;
    this.timeoutMs = o.timeoutMs ?? 20_000;
  }

  private async call(method: string, path: string, body?: Buffer): Promise<Response> {
    assertSafePath(path);
    const url = new URL(this.o.url);
    url.searchParams.set('path', path);
    const res = await this.fetchImpl(url, {
      method,
      headers: { 'X-Storage-Token': this.o.token, ...(body ? { 'Content-Type': 'application/octet-stream' } : {}) },
      body,
      signal: AbortSignal.timeout(this.timeoutMs)});
    if (res.status === 404 || res.ok) return res;
    // El cuerpo de error del script es {"error": CODIGO}; nunca incluye el token.
    const detail = await res.text().catch(() => '');
    throw new Error(`Almacén de adjuntos: ${method} ${path} -> ${res.status} ${detail.slice(0, 200)}`);
  }

  /** index.php no atiende HEAD: se usa GET y se descarta el cuerpo (solo ocurre al reemplazar un adjunto). */
  async exists(path: string): Promise<boolean> {
    const res = await this.call('GET', path);
    await res.body?.cancel();
    return res.status !== 404;
  }

  /** Devuelve el adjunto como data URL, o null si no existe. */
  async get(path: string): Promise<string | null> {
    const res = await this.call('GET', path);
    if (res.status === 404) return null;
    const type = (res.headers.get('content-type') ?? 'application/octet-stream').split(';')[0]!.trim();
    return `data:${type};base64,${Buffer.from(await res.arrayBuffer()).toString('base64')}`;
  }

  /** Bytes de un data URL base64; lanza si el contenido no tiene ese formato. */
  static decode(path: string, dataUrl: string): Buffer {
    const m = DATA_URL.exec(dataUrl);
    if (!m) throw new Error(`Adjunto con formato inesperado (se esperaba un data URL base64): ${path}`);
    return Buffer.from(m[2] as string, 'base64');
  }

  async put(path: string, bytes: Buffer): Promise<void> {
    await this.call('PUT', path, bytes);
  }

  async delete(path: string): Promise<void> {
    await this.call('DELETE', path);
  }
}

/**
 * Envuelve otro DataStore y saca los adjuntos (rutas bajo BLOB_ROOT) hacia Hostinger; el resto sigue en el almacén interno.
 * Los adjuntos que aún estén en el almacén interno (anteriores a este cambio) se siguen leyendo de ahí.
 *
 * Orden de un commit: subir adjuntos -> commit interno -> borrar adjuntos eliminados. Si el commit interno falla, se
 * borran los adjuntos recién creados (no los que se sobrescribieron: su versión anterior ya no existe).
 */
export class BlobOffloadStore implements DataStore {
  constructor(private readonly inner: DataStore, private readonly blobs: HostingerBlobs) {}

  head(): Promise<string> {
    return this.inner.head();
  }

  readAll(rev?: string): Promise<Snapshot> {
    return this.inner.readAll(rev);
  }

  async readFile(path: string): Promise<string | null> {
    if (!isBlobPath(path)) return this.inner.readFile(path);
    return (await this.blobs.get(path)) ?? this.inner.readFile(path);
  }

  async commit(a: CommitArgs): Promise<{ rev: string }> {
    const rest: Record<string, string | null> = {};
    const uploads: [string, Buffer][] = [];
    const removals: string[] = [];
    for (const [p, c] of Object.entries(a.changes)) {
      if (!isBlobPath(p)) rest[p] = c;
      else if (c === null) removals.push(p);
      else {
        assertSafePath(p);
        uploads.push([p, HostingerBlobs.decode(p, c)]);
      }
    }
    if (uploads.length === 0 && removals.length === 0) return this.inner.commit(a);

    // Revisión obsoleta: fallar antes de subir nada (el commit interno vuelve a comprobarlo de forma atómica).
    if (uploads.length) {
      const actual = await this.inner.head();
      if (actual !== a.expectedRev) throw new ConflictError(a.expectedRev, actual);
    }
    const created: string[] = [];
    for (const [p, c] of uploads) {
      if (!(await this.blobs.exists(p))) created.push(p);
      await this.blobs.put(p, c);
    }
    // Un adjunto antiguo que solo exista en el almacén interno también se borra de ahí.
    for (const p of removals) if ((await this.inner.readFile(p)) !== null) rest[p] = null;

    let result: { rev: string };
    try {
      result = await this.inner.commit({ ...a, changes: rest });
    } catch (e) {
      await Promise.allSettled(created.map((p) => this.blobs.delete(p)));
      throw e;
    }
    // El commit ya quedó: si un borrado falla, solo queda un archivo huérfano en Hostinger (privado, sin referencia).
    await Promise.allSettled(removals.map((p) => this.blobs.delete(p)));
    return result;
  }
}
