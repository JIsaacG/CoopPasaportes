import { isBlobPath } from '../store/types.js';

/** Vista en memoria de los archivos JSON de una revisión, con registro de cambios. */
export class Workspace {
  private parsed = new Map<string, unknown>();
  private touched = new Map<string, string | null>();

  constructor(private readonly base: ReadonlyMap<string, string>) {}

  has(path: string): boolean {
    const t = this.touched.get(path);
    return t !== undefined ? t !== null : this.base.has(path);
  }

  read<T>(path: string): T | undefined {
    if (this.parsed.has(path)) return this.parsed.get(path) as T;
    const raw = this.touched.has(path) ? this.touched.get(path) : this.base.get(path);
    if (raw === undefined || raw === null) return undefined;
    const v = JSON.parse(raw) as T;
    this.parsed.set(path, v);
    return v;
  }

  write(path: string, value: unknown): void {
    this.parsed.set(path, value);
    this.touched.set(path, `${JSON.stringify(value, null, 2)}\n`);
  }

  /** Escribe un adjunto tal cual (sin JSON). No queda en la caché de la revisión. */
  writeBlob(path: string, content: string): void {
    this.parsed.delete(path);
    this.touched.set(path, content);
  }

  remove(path: string): void {
    this.parsed.delete(path);
    this.touched.set(path, null);
  }

  list(prefix: string): string[] {
    const out = new Set<string>();
    for (const p of this.base.keys()) if (p.startsWith(prefix)) out.add(p);
    for (const [p, v] of this.touched) {
      if (!p.startsWith(prefix)) continue;
      if (v === null) out.delete(p);
      else out.add(p);
    }
    return [...out].sort();
  }

  /** Cambios acumulados, listos para DataStore.commit. */
  changes(): Record<string, string | null> {
    // Los objetos mutados tras `write` se re-serializan para reflejar el estado final.
    for (const [p, v] of this.touched) if (v !== null && !isBlobPath(p) && this.parsed.has(p)) this.touched.set(p, `${JSON.stringify(this.parsed.get(p), null, 2)}\n`);
    return Object.fromEntries(this.touched);
  }

  /** Aplica los cambios sobre el mapa base (caché tras un commit exitoso). */
  materialize(): Map<string, string> {
    const out = new Map(this.base);
    for (const [p, v] of Object.entries(this.changes())) {
      if (isBlobPath(p)) continue;
      if (v === null) out.delete(p);
      else out.set(p, v);
    }
    return out;
  }

  get dirty(): boolean {
    return this.touched.size > 0;
  }
}
