import { mkdir, readFile, readdir, rename, rm, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { Mutex } from '../util/mutex.js';
import { assertSafePath, BLOB_ROOT, ConflictError, type CommitArgs, type DataStore, type Snapshot } from './types.js';

interface Manifest { rev: string; seq: number }
interface Pending { rev: string; seq: number; parent: string; message: string; at: string; changes: Record<string, string | null> }

const padRev = (n: number): string => String(n).padStart(10, '0');

/** Persistencia en disco: un commit = journal `_pending.json` + archivos + historial + manifiesto (punto de confirmación). */
export class FsDataStore implements DataStore {
  private lock = new Mutex();
  private recovered = false;
  constructor(private readonly root: string) {}

  private abs(rel: string): string {
    return join(this.root, ...rel.split('/'));
  }
  private async atomicWrite(path: string, content: string): Promise<void> {
    await mkdir(dirname(path), { recursive: true });
    const tmp = `${path}.tmp-${process.pid}-${Date.now()}`;
    await writeFile(tmp, content, 'utf8');
    await rename(tmp, path);
  }
  private async readManifest(): Promise<Manifest> {
    try {
      return JSON.parse(await readFile(this.abs('_manifest.json'), 'utf8')) as Manifest;
    } catch {
      return { rev: padRev(0), seq: 0 };
    }
  }
  private async applyPending(p: Pending): Promise<void> {
    for (const [rel, content] of Object.entries(p.changes)) {
      assertSafePath(rel);
      if (content === null) await rm(this.abs(rel), { force: true });
      else await this.atomicWrite(this.abs(rel), content);
    }
    await this.atomicWrite(
      this.abs(`_history/${p.rev}.json`),
      JSON.stringify({ rev: p.rev, parent: p.parent, message: p.message, at: p.at, paths: Object.keys(p.changes) }, null, 2),
    );
    await this.atomicWrite(this.abs('_manifest.json'), JSON.stringify({ rev: p.rev, seq: p.seq }));
    await rm(this.abs('_pending.json'), { force: true });
  }
  private async recover(): Promise<void> {
    if (this.recovered) return;
    this.recovered = true;
    let pending: Pending;
    try {
      pending = JSON.parse(await readFile(this.abs('_pending.json'), 'utf8')) as Pending;
    } catch {
      return;
    }
    const m = await this.readManifest();
    if (pending.seq > m.seq) await this.applyPending(pending);
    else await rm(this.abs('_pending.json'), { force: true });
  }

  async head(): Promise<string> {
    await this.recover();
    return (await this.readManifest()).rev;
  }

  async readAll(rev?: string): Promise<Snapshot> {
    await this.recover();
    const m = await this.readManifest();
    if (rev && rev !== m.rev) throw new Error(`FsDataStore solo sirve la revisión vigente (${m.rev}); se pidió ${rev}`);
    const files = new Map<string, string>();
    const walk = async (rel: string): Promise<void> => {
      let entries;
      try {
        entries = await readdir(this.abs(rel || '.'), { withFileTypes: true });
      } catch {
        return;
      }
      for (const e of entries) {
        if (!rel && (e.name.startsWith('_') || e.name === BLOB_ROOT)) continue;
        if (e.name.includes('.tmp-')) continue;
        const child = rel ? `${rel}/${e.name}` : e.name;
        if (e.isDirectory()) await walk(child);
        else files.set(child, await readFile(this.abs(child), 'utf8'));
      }
    };
    await walk('');
    return { rev: m.rev, files };
  }

  async readFile(path: string): Promise<string | null> {
    assertSafePath(path);
    await this.recover();
    try {
      return await readFile(this.abs(path), 'utf8');
    } catch {
      return null;
    }
  }

  commit(a: CommitArgs): Promise<{ rev: string }> {
    return this.lock.run(async () => {
      await this.recover();
      const m = await this.readManifest();
      if (m.rev !== a.expectedRev) throw new ConflictError(a.expectedRev, m.rev);
      for (const p of Object.keys(a.changes)) assertSafePath(p);
      const seq = m.seq + 1;
      const pending: Pending = { rev: padRev(seq), seq, parent: m.rev, message: a.message, at: new Date().toISOString(), changes: a.changes };
      await this.atomicWrite(this.abs('_pending.json'), JSON.stringify(pending));
      await this.applyPending(pending);
      return { rev: pending.rev };
    });
  }
}
