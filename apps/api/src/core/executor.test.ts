import { MemberInput } from '@coopasaportes/contracts';
import { describe, expect, it } from 'vitest';
import { demoMember } from '../seed/data.js';
import { createMember } from '../handlers/members.js';
import { ConflictError, type CommitArgs, type DataStore } from '../store/types.js';
import { makeHarness } from '../testkit.js';
import { CommandExecutor } from './executor.js';

async function adminId(h: Awaited<ReturnType<typeof makeHarness>>): Promise<string> {
  const snap = await h.store.readAll();
  for (const [p, c] of snap.files) if (p.startsWith('config/access/') && c.includes('"admincoopasaportes"')) return (JSON.parse(c) as { id: string }).id;
  throw new Error('admin no encontrado');
}

const newMember = (n: number, extra: Partial<MemberInput> = {}): MemberInput => ({ ...demoMember(n), ...extra });

/** Ejecuta `hook` justo antes del primer commit: simula a otro escritor que avanza la rama. */
class RacingStore implements DataStore {
  private fired = false;
  constructor(private readonly inner: DataStore, private readonly hook: () => Promise<void>) {}
  head() { return this.inner.head(); }
  readAll(rev?: string) { return this.inner.readAll(rev); }
  readFile(path: string) { return this.inner.readFile(path); }
  async commit(a: CommitArgs) {
    if (!this.fired) {
      this.fired = true;
      await this.hook();
    }
    return this.inner.commit(a);
  }
}

describe('CommandExecutor', () => {
  it('idempotencia: misma clave y mismo contenido devuelven el mismo resultado sin duplicar', async () => {
    const h = await makeHarness({ backend: 'documentos' });
    const uid = await adminId(h);
    const run = () => h.deps.exec.run({ name: 'member.create', userId: uid, permission: 'members.write', payload: newMember(120), idempotencyKey: 'idem-key-0001', handler: createMember });
    const a = await run();
    const before = h.store.log.length;
    const b = await run();
    expect(b.command_id).toBe(a.command_id);
    expect(b.data).toEqual(a.data);
    expect(h.store.log.length).toBe(before);
    expect((await h.deps.exec.read(uid, null, (c) => c.repo.members().length)).data).toBe(48);
  });

  it('idempotencia: misma clave con contenido distinto es conflicto 409', async () => {
    const h = await makeHarness({ backend: 'documentos' });
    const uid = await adminId(h);
    const base = { name: 'member.create', userId: uid, permission: 'members.write' as const, idempotencyKey: 'idem-key-0002', handler: createMember };
    await h.deps.exec.run({ ...base, payload: newMember(121) });
    await expect(h.deps.exec.run({ ...base, payload: newMember(122) })).rejects.toMatchObject({ status: 409, code: 'IDEMPOTENCY_KEY_REUSED' });
  });

  it('dos escritores: el segundo revalida contra la revisión nueva y detecta el duplicado', async () => {
    const h = await makeHarness({ backend: 'documentos' });
    const uid = await adminId(h);
    const winner = h.deps.exec;
    const racing = new CommandExecutor(new RacingStore(h.store, async () => {
      await winner.run({ name: 'member.create', userId: uid, permission: 'members.write', payload: newMember(130), handler: createMember });
    }));
    const attempt = racing.run({ name: 'member.create', userId: uid, permission: 'members.write', payload: newMember(130), handler: createMember });
    await expect(attempt).rejects.toMatchObject({ status: 409, code: 'DUPLICATE_MEMBER' });
    const members = (await winner.read(uid, null, (c) => c.repo.members())).data;
    expect(members.filter((m) => m.doc_number === newMember(130).doc_number)).toHaveLength(1);
  });

  it('dos escritores sin choque lógico: el segundo reintenta y ambos quedan confirmados con folios distintos', async () => {
    const h = await makeHarness({ backend: 'documentos' });
    const uid = await adminId(h);
    const winner = h.deps.exec;
    const racing = new CommandExecutor(new RacingStore(h.store, async () => {
      await winner.run({ name: 'member.create', userId: uid, permission: 'members.write', payload: newMember(140), handler: createMember });
    }));
    const r = await racing.run({ name: 'member.create', userId: uid, permission: 'members.write', payload: newMember(141), handler: createMember });
    expect(r.ok).toBe(true);
    const members = (await winner.read(uid, null, (c) => c.repo.members())).data;
    const codes = members.map((m) => m.code);
    expect(new Set(codes).size).toBe(codes.length);
    expect(members.some((m) => m.doc_number === newMember(140).doc_number)).toBe(true);
    expect(members.some((m) => m.doc_number === newMember(141).doc_number)).toBe(true);
  });

  it('agota los reintentos con 409 si el conflicto persiste', async () => {
    const h = await makeHarness({ backend: 'documentos' });
    const uid = await adminId(h);
    const always: DataStore = { head: () => h.store.head(), readAll: (r) => h.store.readAll(r), readFile: (p) => h.store.readFile(p), commit: async (a) => { throw new ConflictError(a.expectedRev, 'otra'); } };
    const ex = new CommandExecutor(always, { maxAttempts: 3 });
    await expect(ex.run({ name: 'member.create', userId: uid, permission: 'members.write', payload: newMember(150), handler: createMember })).rejects.toMatchObject({ code: 'REVISION_CONFLICT' });
  });
});
