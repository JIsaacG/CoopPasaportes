export interface Snapshot {
  rev: string;
  files: Map<string, string>;
}
export interface CommitArgs {
  expectedRev: string;
  /** ruta -> contenido (null = borrar) */
  changes: Record<string, string | null>;
  message: string;
}
export interface DataStore {
  head(): Promise<string>;
  readAll(rev?: string): Promise<Snapshot>;
  /** Atómico. Lanza ConflictError si expectedRev != head. */
  commit(a: CommitArgs): Promise<{ rev: string }>;
  /** Lee un archivo de la revisión vigente (se usa para los adjuntos, que no viajan en readAll). null si no existe. */
  readFile(path: string): Promise<string | null>;
}
/** Adjuntos pesados (imágenes): se confirman en el mismo commit pero se excluyen de readAll para no inflar cada lectura. */
export const BLOB_ROOT = 'documents';
export const isBlobPath = (p: string): boolean => p.startsWith(`${BLOB_ROOT}/`);
export class ConflictError extends Error {
  readonly code = 'REVISION_CONFLICT';
  constructor(public readonly expected: string, public readonly actual: string) {
    super(`Conflicto de revisión: esperada ${expected}, actual ${actual}`);
  }
}
const SAFE_PATH = /^[A-Za-z0-9][A-Za-z0-9_.@-]*(\/[A-Za-z0-9][A-Za-z0-9_.@-]*)*$/;
export function assertSafePath(p: string): void {
  if (!SAFE_PATH.test(p) || p.includes('..')) throw new Error(`Ruta de datos no permitida: ${p}`);
}
