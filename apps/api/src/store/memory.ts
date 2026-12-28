import { Mutex } from '../util/mutex.js';
import { assertSafePath, ConflictError, isBlobPath, type CommitArgs, type DataStore, type Snapshot } from './types.js';

export class MemoryDataStore implements DataStore {
  private seq = 0;
  private files = new Map<string, string>();
  private history = new Map<string, Map<string, string>>();
  private lock = new Mutex();
  readonly log: { rev: string; message: string }[] = [];

  private rev(): string {
    return String(this.seq).padStart(10, '0');
  }
  async head(): Promise<string> {
    return this.rev();
  }
  async readAll(rev?: string): Promise<Snapshot> {
    const withoutBlobs = (m: Map<string, string>) => new Map([...m].filter(([p]) => !isBlobPath(p)));
    if (rev && rev !== this.rev()) {
      const old = this.history.get(rev);
      if (!old) throw new Error(`Revisión desconocida ${rev}`);
      return { rev, files: withoutBlobs(old) };
    }
    return { rev: this.rev(), files: withoutBlobs(this.files) };
  }
  async readFile(path: string): Promise<string | null> {
    assertSafePath(path);
    return this.files.get(path) ?? null;
  }
  commit(a: CommitArgs): Promise<{ rev: string }> {
    return this.lock.run(async () => {
      if (a.expectedRev !== this.rev()) throw new ConflictError(a.expectedRev, this.rev());
      this.history.set(this.rev(), new Map(this.files));
      for (const [p, c] of Object.entries(a.changes)) {
        assertSafePath(p);
        if (c === null) this.files.delete(p);
        else this.files.set(p, c);
      }
      this.seq += 1;
      this.log.push({ rev: this.rev(), message: a.message });
      return { rev: this.rev() };
    });
  }
}
