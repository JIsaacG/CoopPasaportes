import { createHash, createHmac, timingSafeEqual } from 'node:crypto';
import type { LoanRec } from './types.js';
import { stableStringify } from '../util/hash.js';

/**
 * Sello de seguridad de los documentos de préstamo.
 *
 * Cada etapa del préstamo (solicitud, aprobación, entrega del dinero y finiquito) recibe un HMAC-SHA256 firmado con una
 * clave que solo conoce el servidor. Del HMAC salen el código de verificación impreso y la semilla del patrón
 * guilloché del documento: sin la clave nadie puede producir un código válido ni el patrón que le corresponde.
 * Cambiar la clave invalida los sellos de los documentos ya impresos.
 */
export type SealStage = 'SOLICITUD' | 'APROBACION' | 'DESEMBOLSO' | 'FINIQUITO';
export type LoanSeal = { stage: SealStage; code: string; seed: string; algorithm: 'coopasaportes-SELLO-v1' };

const ALPHABET = '0123456789ABCDEFGHJKMNPQRSTVWXYZ'; // base32 de Crockford: sin I, L, O, U
const sealKey = (secret: string): Buffer => createHash('sha256').update(`coopasaportes-sello-documentos|${secret}`).digest();

export function currentStage(loan: LoanRec): SealStage {
  if (loan.disbursed_at) return 'DESEMBOLSO';
  if (loan.approved_at) return 'APROBACION';
  return 'SOLICITUD';
}

/**
 * El certificado de finiquito existe mientras el préstamo siga cancelado. Si se anula el recibo que lo canceló, el préstamo
 * se reabre (sin fecha de cierre) y el código deja de verificarse; al cancelarse otra vez cambia la fecha y con ella el código.
 */
export function isSettled(loan: LoanRec): boolean {
  return loan.status === 'CANCELADO_POR_PAGO' && Boolean(loan.closed_at) && Boolean(loan.disbursed_at);
}

/** Etapas por las que ya pasó el préstamo (un documento de solicitud sigue siendo verificable después de aprobado). */
export function reachedStages(loan: LoanRec): SealStage[] {
  return [
    ...(['SOLICITUD'] as SealStage[]), ...(loan.approved_at ? ['APROBACION' as const] : []), ...(loan.disbursed_at ? ['DESEMBOLSO' as const] : []),
    ...(isSettled(loan) ? ['FINIQUITO' as const] : [])];
}

/** Solo datos que no cambian después de cada etapa: el sello de un papel impreso debe seguir siendo válido. */
function canonical(loan: LoanRec, stage: SealStage): Record<string, unknown> {
  const base = {
    v: 1, stage, id: loan.id, number: loan.number, member_id: loan.member_id, product_id: loan.product_id,
    principal: loan.principal, installments: loan.installments, purpose: loan.purpose, requested_at: loan.requested_at,
    guarantor_member_id: loan.guarantor_member_id ?? null};
  if (stage === 'SOLICITUD') return base;
  const approved = { ...base, approved_at: loan.approved_at, schedule_hash: loan.contract?.simulation.schedule_hash ?? null };
  if (stage === 'APROBACION') return approved;
  const disbursed = { ...approved, disbursed_at: loan.disbursed_at, disbursement_date: loan.disbursement_date, disbursement_account_id: loan.disbursement_account_id };
  if (stage === 'DESEMBOLSO') return disbursed;
  return { ...disbursed, closed_at: loan.closed_at, closed_reason: loan.closed_reason ?? null, refinanced_by: loan.refinanced_by ?? null };
}

function codeFrom(mac: Buffer): string {
  let bits = 0n;
  for (const b of mac.subarray(0, 10)) bits = (bits << 8n) | BigInt(b);
  let out = '';
  for (let i = 0; i < 15; i++) out += ALPHABET[Number((bits >> BigInt(75 - 5 * (i + 1))) & 31n)];
  return `${out.slice(0, 5)}-${out.slice(5, 10)}-${out.slice(10)}`;
}

export function sealLoan(secret: string, loan: LoanRec, stage: SealStage = currentStage(loan)): LoanSeal {
  const mac = createHmac('sha256', sealKey(secret)).update(stableStringify(canonical(loan, stage))).digest();
  return { stage, code: codeFrom(mac), seed: mac.toString('hex'), algorithm: 'coopasaportes-SELLO-v1' };
}

/** «abcde 12345-xyz» → «ABCDE-12345-XYZ..»; tolera espacios, minúsculas y las letras que se confunden (O→0, I/L→1). */
export function normalizeCode(raw: string): string {
  const s = raw.toUpperCase().replace(/[^0-9A-Z]/g, '').replace(/O/g, '0').replace(/[IL]/g, '1');
  return s.length === 15 ? `${s.slice(0, 5)}-${s.slice(5, 10)}-${s.slice(10)}` : s;
}

/** Busca el préstamo y la etapa a los que pertenece un código impreso. */
export function verifySeal(secret: string, loans: LoanRec[], raw: string): { loan: LoanRec; stage: SealStage } | null {
  const code = normalizeCode(raw);
  if (code.length !== 17) return null;
  const want = Buffer.from(code);
  for (const loan of loans) {
    for (const stage of reachedStages(loan)) {
      const got = Buffer.from(sealLoan(secret, loan, stage).code);
      if (got.length === want.length && timingSafeEqual(got, want)) return { loan, stage };
    }
  }
  return null;
}
