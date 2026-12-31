/**
 * Prueba de integración del importador de Excel contra PGlite.
 * Usa datos ficticios que imitan la estructura del Excel real: NO datos de socios reales.
 */
import { randomBytes } from 'node:crypto';
import { PGlite } from '@electric-sql/pglite';
import { afterAll, describe, expect, it } from 'vitest';
import { PgBackend } from './backend.js';
import { PiiCipher } from './cifrado.js';
import { migrate } from './migrate.js';
import { liteClient, PgliteRunner } from './pglite.js';
import { pgSeedTarget } from './semilla.js';
import { MemoryBlobStore } from '../store/blobs.js';
import { runImport, type ExcelMember, type ExcelLoan } from './importar-excel.js';

const cipher = new PiiCipher({ version: 1, keys: new Map([[1, randomBytes(32)]]), indexKey: randomBytes(32) });

describe('importar-excel: runImport con PGlite', () => {
  let lite: PGlite;

  afterAll(async () => { await lite?.close(); });

  it('importa afiliados, un préstamo y aportaciones sobre una base migrada vacía', async () => {
    lite = await PGlite.create();
    const db = liteClient(lite);
    await migrate(db);
    await db.exec('UPDATE coopasaportes.security_policy SET mfa_required_for_staff = false');

    const blobs = new MemoryBlobStore();
    const runner = new PgliteRunner(lite);
    const backend = new PgBackend({ db: runner, cipher, blobs });
    const target = pgSeedTarget({ owner: db, backend, cipher, blobs, label: 'prueba importar' });

    const fakeMembers: ExcelMember[] = [
      { no: 1, dni: '0801-1990-00001', fullName: 'Juan Alberto Lopez Rivera', contribDec: 5000 },
      { no: 2, dni: '0801-1990-00002', fullName: 'Ana Ramirez', contribDec: 6000 },
      { no: 3, dni: '0801-1990-00003', fullName: 'Carlos Eduardo Hernandez Cruz', contribDec: 0 },
    ];

    const fakeLoans: ExcelLoan[] = [
      { date: '2026-12-24', borrowerName: 'Juan Alberto Lopez Rivera', amount: 10000, rate: 0.10, term: 1, balance: 10000, guarantorName: 'Ana Ramirez' },
    ];

    const logs: string[] = [];
    const result = await runImport({
      target,
      members: fakeMembers,
      loans: fakeLoans,
      log: (msg) => logs.push(msg),
    });

    expect(result.members).toBe(3);
    expect(result.loans).toBe(1);
    expect(result.contributions).toBe(2);
    expect(result.contributionTotal).toBe(11000);

    const memberRows = await db.query<{ n: number }>('SELECT count(*)::int AS n FROM coopasaportes.member');
    expect(memberRows[0]!.n).toBe(3);

    const loanRows = await db.query<{ n: number }>('SELECT count(*)::int AS n FROM coopasaportes.loan');
    expect(loanRows[0]!.n).toBe(1);

    const receiptRows = await db.query<{ n: number }>('SELECT count(*)::int AS n FROM coopasaportes.receipt');
    expect(receiptRows[0]!.n).toBe(2);

    expect(logs.some((l) => l.includes('gerente'))).toBe(true);
    expect(logs.some((l) => l.includes('CAJA'))).toBe(true);
  }, 30_000);

  it('rechaza una base que ya tiene datos', async () => {
    // The previous test left data in the PGlite instance
    const db = liteClient(lite);
    const blobs = new MemoryBlobStore();
    const runner = new PgliteRunner(lite);
    const backend = new PgBackend({ db: runner, cipher, blobs });
    const target = pgSeedTarget({ owner: db, backend, cipher, blobs });

    await expect(runImport({
      target,
      members: [{ no: 1, dni: '0000-0000-00001', fullName: 'Test Test', contribDec: 0 }],
      loans: [],
    })).rejects.toThrow('ya tiene datos');
  });
});
