import { mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { dirname, extname, join } from 'node:path';
import { assertSafePath } from './types.js';
import { HostingerBlobs } from './hostinger.js';

/** Almacén de adjuntos (fotos del expediente, comprobantes). La base solo guarda la referencia, el tipo, el tamaño y la huella. */
export interface BlobStore {
  /** El adjunto como data URL, o null si no existe. */
  get(path: string): Promise<string | null>;
  exists(path: string): Promise<boolean>;
  put(path: string, dataUrl: string): Promise<void>;
  delete(path: string): Promise<void>;
}

/** Hostinger (producción): el script privado de infra/hostinger-archivos. */
export class HostingerBlobStore implements BlobStore {
  constructor(private readonly h: HostingerBlobs) {}
  get(path: string) { return this.h.get(path); }
  exists(path: string) { return this.h.exists(path); }
  put(path: string, dataUrl: string) { return this.h.put(path, HostingerBlobs.decode(path, dataUrl)); }
  delete(path: string) { return this.h.delete(path); }
}

/** Pruebas. */
export class MemoryBlobStore implements BlobStore {
  readonly files = new Map<string, string>();
  async get(path: string) { return this.files.get(path) ?? null; }
  async exists(path: string) { return this.files.has(path); }
  async put(path: string, dataUrl: string) { assertSafePath(path); this.files.set(path, dataUrl); }
  async delete(path: string) { this.files.delete(path); }
}

const TYPES: Record<string, string> = { '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.png': 'image/png', '.webp': 'image/webp', '.pdf': 'application/pdf' };

/** Desarrollo local: bytes reales en un directorio ignorado por Git. */
export class FsBlobStore implements BlobStore {
  constructor(private readonly root: string) {}
  private abs(path: string): string {
    assertSafePath(path);
    return join(this.root, ...path.split('/'));
  }
  async get(path: string) {
    try {
      const bytes = await readFile(this.abs(path));
      return `data:${TYPES[extname(path).toLowerCase()] ?? 'application/octet-stream'};base64,${bytes.toString('base64')}`;
    } catch {
      return null;
    }
  }
  async exists(path: string) { return (await this.get(path)) !== null; }
  async put(path: string, dataUrl: string) {
    const p = this.abs(path);
    await mkdir(dirname(p), { recursive: true });
    await writeFile(p, HostingerBlobs.decode(path, dataUrl));
  }
  async delete(path: string) { await rm(this.abs(path), { force: true }); }
}

/**
 * Adjuntos de un entorno de pruebas guardados en el mismo almacén privado que los reales, pero bajo su propia carpeta
 * (BLOB_PREFIX): nunca pisan ni leen un documento real. La base guarda la ruta sin el prefijo.
 */
export class PrefixedBlobStore implements BlobStore {
  constructor(private readonly inner: BlobStore, private readonly prefix: string) {
    if (!/^[a-z0-9][a-z0-9_-]{2,40}$/.test(prefix)) throw new Error('BLOB_PREFIX: solo minúsculas, números, guion y guion bajo (3 a 41)');
  }
  private p(path: string): string { return `${this.prefix}/${path}`; }
  get(path: string) { return this.inner.get(this.p(path)); }
  exists(path: string) { return this.inner.exists(this.p(path)); }
  put(path: string, dataUrl: string) { return this.inner.put(this.p(path), dataUrl); }
  delete(path: string) { return this.inner.delete(this.p(path)); }
}
