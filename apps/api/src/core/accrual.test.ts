import { describe, expect, it } from 'vitest';
import { makeHarness } from '../testkit.js';
import { accrueLoanThrough, loanDues, unpaidByInstallment } from './accrual.js';
import type { LoanRec } from './types.js';

async function demoLoan(): Promise<LoanRec> {
  const h = await makeHarness();
  const snap = await h.files();
  for (const [p, c] of snap.files) {
    if (!p.startsWith('state/loans/')) continue;
    const l = JSON.parse(c) as LoanRec;
    if (l.status === 'DESEMBOLSADO') return l;
  }
  throw new Error('sin préstamo demo');
}

describe('accrueLoanThrough', () => {
  it('es idempotente y aditivo (dos tramos = un tramo, ±0.02 por redondeo)', async () => {
    const loan = await demoLoan();
    const once = accrueLoanThrough(loan, '2026-10-16');
    const again = accrueLoanThrough(once.loan, '2026-10-16');
    expect(again.loan).toBe(once.loan);
    expect(again.interest).toBe('0.00');
    const half = accrueLoanThrough(loan, '2026-10-10');
    const rest = accrueLoanThrough(half.loan, '2026-10-16');
    const sum = (a: LoanRec): number => Number(a.accrual.interest_accrued) + Number(a.accrual.late_accrued);
    expect(Math.abs(sum(rest.loan) - sum(once.loan))).toBeLessThanOrEqual(0.02);
  });

  it('el interés devengado hasta la primera cuota iguala al del cronograma; la mora no corre durante la gracia', async () => {
    const loan = await demoLoan();
    const unpaidLoan: LoanRec = { ...loan, paid: { capital: '0.00', interest: '0.00', fees: '0.00', late: '0.00' }, accrual: { through: loan.disbursement_date, interest_accrued: '0.00', late_accrued: '0.00' } };
    const first = unpaidLoan.schedule[0]!;
    const r = accrueLoanThrough(unpaidLoan, first.due_date);
    expect(r.interest).toBe(first.interest);
    expect(r.late).toBe('0.00');
    const inGrace = accrueLoanThrough(unpaidLoan, '2026-10-06'); // 5 días de gracia
    expect(inGrace.late).toBe('0.00');
    const after = accrueLoanThrough(unpaidLoan, '2026-10-16');
    expect(Number(after.late)).toBeGreaterThan(0);
  });

  it('los pagos de capital se aplican a las cuotas más antiguas', async () => {
    const loan = await demoLoan();
    const u = unpaidByInstallment(loan.schedule, '800.00');
    expect(u[0]).toBe('0.00');
    expect(u[1]).toBe((Number(loan.schedule[1]!.capital) - (800 - Number(loan.schedule[0]!.capital))).toFixed(2));
    expect(u[2]).toBe(loan.schedule[2]!.capital);
    const dues = loanDues(loan, loan.schedule[0]!.due_date);
    expect(dues.outstanding).toBe((Number(loan.principal) - Number(loan.paid.capital)).toFixed(2));
  });
});
