import { CommandExecutor } from '../core/executor.js';
import type { SeedTarget } from '../seed/seed.js';
import type { BlobStore } from '../store/blobs.js';
import type { PgBackend } from './backend.js';
import type { PiiCipher } from './cifrado.js';
import type { SqlClient } from './migrate.js';
import { publishDocs } from './publicar.js';

/**
 * Siembra (datos ficticios) en PostgreSQL. El propietario carga ajustes y usuarios y abre una sesión para cada usuario;
 * todo lo demás pasa por la API con esas sesiones, así que la siembra recorre RLS, triggers y cifrado como el uso real.
 */
export function pgSeedTarget(o: { owner: SqlClient; backend: PgBackend; cipher: PiiCipher; blobs: BlobStore; label?: string }): SeedTarget {
  const sessions = new Map<string, Promise<string>>();
  return {
    initialized: async () => ((await o.owner.query<{ n: number }>('SELECT count(*)::int AS n FROM coopasaportes.settings'))[0]?.n ?? 0) > 0,
    boot: async (files) => {
      await o.owner.exec('BEGIN');
      try {
        await publishDocs(o.owner, { files: new Map(Object.entries(files)), readBlob: async () => null, blobs: o.blobs, cipher: o.cipher });
        await o.owner.exec('COMMIT');
      } catch (e) {
        await o.owner.exec('ROLLBACK');
        throw e;
      }
    },
    executor: () => new CommandExecutor(o.backend),
    session: (userId) => {
      let s = sessions.get(userId);
      if (!s) {
        s = o.owner.query<{ t: string }>('SELECT coopasaportes.session_create($1, true, NULL, $2) AS t', [userId, o.label ?? 'siembra']).then((r) => r[0]!.t);
        sessions.set(userId, s);
      }
      return s;
    },
    revision: async () => (await o.owner.query<{ n: string }>('SELECT count(*)::text AS n FROM coopasaportes.event'))[0]?.n ?? '0'};
}
