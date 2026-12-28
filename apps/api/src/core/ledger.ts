import type { JournalEntry, JournalLine } from '@coopasaportes/contracts';
import { dec, m2, ZERO } from '../util/money.js';

export const ACC = {
  CARTERA: 'CARTERA_CREDITOS',
  INT_COBRAR: 'INTERESES_POR_COBRAR',
  INGRESO_INT: 'INGRESO_INTERESES',
  MORA_COBRAR: 'MORA_POR_COBRAR',
  INGRESO_MORA: 'INGRESO_MORA',
  APORTACIONES: 'APORTACIONES_AFILIADOS',
  aportaciones: RESULTADOS: 'UTILIDADES_DEL_PERIODO',
  INGRESO_GASTOS: 'INGRESO_GASTOS_ADMINISTRATIVOS',
  /** Lo pagado de más al cancelar un préstamo (menos de L 1.00), a favor de la cooperativa. */
  INGRESO_SOBRANTES: 'INGRESO_SOBRANTES_DE_PAGO',
  APERTURA: 'FONDOS_APERTURA',
  treasury: (code: string) => `TESORERIA:${code}`} as const;

export const dr = (account: string, amount: string, memo?: string): JournalLine => ({ account, debit: m2(amount), credit: ZERO, ...(memo ? { memo } : {}) });
export const cr = (account: string, amount: string, memo?: string): JournalLine => ({ account, debit: ZERO, credit: m2(amount), ...(memo ? { memo } : {}) });

export function isBalanced(lines: JournalLine[]): boolean {
  const d = lines.reduce((a, l) => a.plus(l.debit), dec(0));
  const c = lines.reduce((a, l) => a.plus(l.credit), dec(0));
  return d.equals(c);
}

export function assertBalanced(entries: JournalEntry[]): void {
  for (const e of entries) {
    if (e.lines.length < 2 || !isBalanced(e.lines)) throw new Error(`Asiento descuadrado ${e.id}: ${e.description}`);
  }
}

/** Quita líneas en cero y devuelve null si el asiento queda vacío. */
export function compact(lines: JournalLine[]): JournalLine[] {
  return lines.filter((l) => !dec(l.debit).isZero() || !dec(l.credit).isZero());
}

export function reverseLines(lines: JournalLine[]): JournalLine[] {
  return lines.map((l) => ({ account: l.account, debit: l.credit, credit: l.debit, ...(l.memo ? { memo: `Reverso: ${l.memo}` } : {}) }));
}
