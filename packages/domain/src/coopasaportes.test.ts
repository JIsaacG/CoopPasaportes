import { describe, expect, it } from 'vitest';
import { cmApplyDraw, cmApplyPayment, cmBalance, cmCuota, cmDistribute, cmDividendDetail, cmDrawPeriod, cmEnsureThrough, cmPayoff, cmPeriodFor, cmPlan, cmRemoveDraw, cmRemovePayment, cmSchedule, cmStatus, type CmLoan } from './coopasaportes.js';

const loan = (o: Partial<CmLoan> = {}): CmLoan => ({ principal: '30000.00', monthly_rate: '0.0125', installments: 12, first_due_date: '2022-10-06', lines: [], ...o });

describe('cuota nivelada (igual que las tablas de la directiva)', () => {
  it('L. 30,000 a 12 meses al 1.25 % → 2,707.75', () => expect(cmCuota('30000', '0.0125', 12)).toBe('2707.75'));
  it('L. 15,040 a 10 meses → 1,609.33', () => expect(cmCuota('15040', '0.0125', 10)).toBe('1609.33'));
  it('L. 35,105 a 24 meses → 1,702.12', () => expect(cmCuota('35105', '0.0125', 24)).toBe('1702.12'));
  it('General: 1 mes al 5 % → monto × 1.05', () => expect(cmCuota('3000', '0.05', 1)).toBe('3150.00'));
  it('la tabla teórica cierra en cero e interés total 2,492.99', () => {
    const rows = cmSchedule({ principal: '30000', monthlyRate: '0.0125', installments: 12, firstDueDate: '2022-10-06' });
    expect(rows[0]).toMatchObject({ interest: '375.00', capital: '2332.75', closing_balance: '27667.25', due_date: '2022-10-06' });
    expect(rows[11]!.closing_balance).toBe('0.00');
    expect(rows.reduce((s, r) => s + Number(r.interest), 0).toFixed(2)).toBe('2492.99');
  });
});

describe('tabla real: interés sobre saldo, capitalización y pagos libres', () => {
  it('reproduce la tabla real de Cleopatra Duarte (pagos de L. 3,000)', () => {
    let l = loan();
    const pagos: [string, string][] = [['2022-09-22', '3000'], ['2022-10-24', '3000'], ['2022-11-29', '3000'], ['2022-12-20', '3000']];
    for (const [date, amount] of pagos) l = cmApplyPayment(l, { date, amount, ref: date, graceDays: 10 }).loan;
    // Excel: 27,375.00 → 24,717.19 → 22,026.15 → 19,301.48
    expect(l.lines.map((x) => x.closing)).toEqual(['27375.00', '24717.19', '22026.15', '19301.48']);
    expect(l.lines[1]!.interest).toBe('342.19');
  });
  it('un mes sin pago capitaliza el interés (L. 20,000 → 20,250)', () => {
    const l = cmEnsureThrough(loan({ principal: '20000', first_due_date: '2021-08-01' }), '2021-08-15');
    expect(l.lines[0]).toMatchObject({ interest: '250.00', paid: '0.00', capital: '-250.00', closing: '20250.00' });
  });
  it('carga histórica: un pago tardío se aplica a la cuota que indicó la cooperativa (L 1,500 al 2 %, como su tabla)', () => {
    const base = loan({ principal: '1500.00', monthly_rate: '0.02', installments: 3, first_due_date: '2026-09-04' });
    // Sin indicar la cuota, el pago del 22-sep (pasada la gracia de la cuota 1) es del mes en curso: la cuota 2.
    expect(cmApplyPayment(base, { date: '2026-09-22', amount: '525', ref: 'a', graceDays: 10 }).period).toBe(2);
    let l = cmApplyPayment(base, { date: '2026-09-22', amount: '525', ref: 'a', graceDays: 10, period: 1 }).loan;
    l = cmApplyPayment(l, { date: '2026-10-28', amount: '550', ref: 'b', graceDays: 10, period: 2 }).loan;
    expect(l.lines.map((x) => [x.interest, x.closing])).toEqual([['30.00', '1005.00'], ['20.10', '475.10']]);
    expect(cmEnsureThrough(l, '2026-11-04').lines[2]).toMatchObject({ interest: '9.50', closing: '484.60' });
    // Nunca a una cuota ya cerrada.
    // Como la tabla de la cooperativa: un pago antes de vencer puede ir a la cuota siguiente, pero nunca más allá del plazo.
    expect(cmApplyPayment(base, { date: '2026-09-02', amount: '500', ref: 'a', graceDays: 10, period: 2 }).loan.lines.map((x) => x.closing)).toEqual(['1530.00', '1060.60']);
    expect(() => cmApplyPayment(base, { date: '2026-09-22', amount: '525', ref: 'a', graceDays: 10, period: 4 })).toThrow(/3 cuotas/);
    expect(() => cmApplyPayment(l, { date: '2026-11-20', amount: '100', ref: 'c', graceDays: 10, period: 1 })).toThrow(/cerrada/);
  });
  it('pago tardío de la última cuota: va a esa cuota y un solo pago cancela el préstamo', () => {
    const base = loan({ principal: '1500.00', monthly_rate: '0.02', installments: 3, first_due_date: '2026-09-04' });
    let l = cmApplyPayment(base, { date: '2026-09-04', amount: '525', ref: 'a', graceDays: 10 }).loan;
    l = cmApplyPayment(l, { date: '2026-10-04', amount: '550', ref: 'b', graceDays: 10 }).loan;
    expect(l.lines.map((x) => x.closing)).toEqual(['1005.00', '475.10']);
    // La cuota 3 venció el 04-nov y no tiene pago: el 23-nov se cobra esa, no la de diciembre.
    expect(cmPeriodFor(l, '2026-11-23', 10)).toBe(3);
    expect(cmPayoff(l, '2026-11-23', 10)).toMatchObject({ period: 3, total: '484.60' });
    expect(cmStatus(l, cmSchedule({ principal: '1500', monthlyRate: '0.02', installments: 3, firstDueDate: '2026-09-04' }), '2026-11-23', 10).arrears).toBe('484.60');
    const r = cmApplyPayment(l, { date: '2026-11-23', amount: '484.60', ref: 'c', graceDays: 10 });
    expect([r.period, r.interest, r.capital]).toEqual([3, '9.50', '475.10']);
    expect(r.loan.lines.map((x) => x.n)).toEqual([1, 2, 3]);
    expect(cmBalance(r.loan)).toBe('0.00');
    expect(() => cmApplyPayment(l, { date: '2026-11-23', amount: '485', ref: 'c', graceDays: 10 })).toThrow(/484\.60/);
    // Con un pago parcial de la última cuota, lo que falta sigue siendo de ese mes hasta que vence el siguiente.
    const parcial = cmApplyPayment(l, { date: '2026-11-05', amount: '400', ref: 'c', graceDays: 10 }).loan;
    expect(cmPayoff(parcial, '2026-11-23', 10)).toMatchObject({ period: 3, total: '84.60' });
    // Pagaré vencido: cada vencimiento sin pago agrega su mes con el interés sobre el saldo vivo (el de noviembre queda
    // capitalizado). El 04-dic vence diciembre: 484.60 × 1.02 = 494.29, y eso es lo que cancela.
    expect(cmPayoff(l, '2026-12-03', 10)).toMatchObject({ period: 3, total: '484.60' });
    expect(cmPayoff(l, '2026-12-20', 10)).toMatchObject({ period: 4, total: '494.29' });
    const dic = cmApplyPayment(l, { date: '2026-12-20', amount: '494.29', ref: 'c', graceDays: 10 });
    expect(dic.parts.map((p) => [p.period, p.amount])).toEqual([[4, '494.29']]);
    expect(dic.loan.lines.map((x) => [x.n, x.paid, x.closing])).toEqual([[1, '525.00', '1005.00'], [2, '550.00', '475.10'], [3, '0.00', '484.60'], [4, '494.29', '0.00']]);
    expect(cmBalance(dic.loan)).toBe('0.00');
  });
  it('un pago tardío va al mes en curso y el mes vencido sin pago se queda con su interés', () => {
    const l = cmApplyPayment(loan(), { date: '2022-10-05', amount: '2707.75', ref: 'a', graceDays: 10 }).loan;
    // La cuota 2 venció el 06-nov y no se pagó; el 05-dic (dentro de la gracia de la 3) el pago es de la 3.
    const r = cmApplyPayment(l, { date: '2022-12-05', amount: '2707.75', ref: 'b', graceDays: 10 });
    expect(r.period).toBe(3);
    // 27,667.25 × 1.25 % = 345.84 capitalizado; la cuota 3 cobra su interés sobre 28,013.09.
    expect(r.loan.lines[1]).toMatchObject({ n: 2, paid: '0.00', interest: '345.84', closing: '28013.09' });
    expect(r.loan.lines[2]).toMatchObject({ n: 3, opening: '28013.09', interest: '350.16' });
    // Si la 2 ya tiene su pago, el pago después de la gracia también es para la cuota siguiente.
    const l2 = cmApplyPayment(l, { date: '2022-11-06', amount: '2707.75', ref: 'b', graceDays: 10 }).loan;
    expect(cmApplyPayment(l2, { date: '2022-11-25', amount: '1000', ref: 'c', graceDays: 10 }).period).toBe(3);
  });
  describe('cuotas vencidas sin pago: el pago va al mes en curso y no se pierde el interés de los meses sin pago', () => {
    // L 20,000 al 2 % en 9 cuotas; siete pagos de más (L 2,623) y las cuotas de octubre y noviembre sin pagar.
    const sched = cmSchedule({ principal: '20000.00', monthlyRate: '0.02', installments: 9, firstDueDate: '2026-03-10' });
    const pagos: [string, string][] = [['2026-03-09', '2623'], ['2026-03-24', '2623'], ['2026-05-04', '2663'], ['2026-06-02', '2623'], ['2026-06-30', '2623'], ['2026-07-27', '2623'], ['2026-09-03', '2623']];
    const base = pagos.reduce((l, [date, amount], k) => cmApplyPayment(l, { date, amount, ref: `r${k}`, graceDays: 10 }).loan,
      loan({ principal: '20000.00', monthly_rate: '0.02', installments: 9, first_due_date: '2026-03-10' }));
    const pay = (l: CmLoan, amount: string, ref: string) => cmApplyPayment(l, { date: '2026-11-24', amount, ref, graceDays: 10, schedule: sched });
    it('cobra lo que se debe al mes en curso: el saldo vivo, con el interés de octubre capitalizado', () => {
      const s = cmStatus(base, sched, '2026-11-24', 10);
      // La cuota del pagaré más vieja sin cubrir se sigue mostrando, pero lo que se cobra es lo que lo pone al día.
      expect(s.oldest_due).toEqual({ n: 8, due_date: '2026-10-10', amount: '1766.77' });
      expect([s.arrears, s.payoff, s.balance]).toEqual(['3568.88', '3568.88', '3568.88']);
      // El 10-dic se agrega diciembre con su interés sobre el saldo vivo.
      expect(cmStatus(base, sched, '2026-12-10', 10).payoff).toBe('3640.26');
    });
    it('un pago parcial va a noviembre (el mes en curso) y octubre se queda sin pago con su interés', () => {
      const r = pay(base, '1766.77', 'a');
      expect(r.parts).toEqual([{ period: 9, amount: '1766.77', interest: '69.98', capital: '1696.79' }]);
      expect(r.loan.lines.slice(-2).map((x) => [x.n, x.opening, x.interest, x.paid, x.closing])).toEqual([
        [8, '3430.29', '68.61', '0.00', '3498.90'], [9, '3498.90', '69.98', '1766.77', '1802.11']]);
      // En el pagaré, el pago cubrió primero la cuota de octubre; falta la de noviembre.
      expect(cmStatus(r.loan, sched, '2026-11-24', 10)).toMatchObject({ oldest_due: { n: 9, due_date: '2026-11-10', amount: '1766.77' }, payoff: '1802.11' });
      const r2 = pay(r.loan, '1802.11', 'b');
      expect([r2.period, cmBalance(r2.loan)]).toEqual([9, '0.00']);
    });
    it('al pagar no se reversa interés: el de los meses sin pago ya causado se queda', () => {
      const devengado = cmEnsureThrough(base, '2026-11-24'); // el devengo ya guardó octubre y noviembre (68.61 + 69.98)
      expect(pay(devengado, '1766.77', 'a').newInterest).toBe('0.00');
      expect(pay(base, '1766.77', 'a').newInterest).toBe('138.59');
    });
    it('el pago que cancela queda en la fila del mes en curso y se anula completo', () => {
      const r = pay(base, '3568.88', 'a');
      expect(r.parts.map((p) => [p.period, p.amount])).toEqual([[9, '3568.88']]);
      expect(cmBalance(r.loan)).toBe('0.00');
      expect(cmRemovePayment(r.loan, 'a').lines.map((x) => x.n)).toEqual([1, 2, 3, 4, 5, 6, 7]);
      expect(() => pay(base, '3570', 'a')).toThrow(/3568\.88/);
    });
    it('no se anula un pago si un mes posterior tiene el pago de otro recibo', () => {
      const r1 = pay(base, '1766.77', 'a');
      const r2 = cmApplyPayment(r1.loan, { date: '2026-12-15', amount: '100', ref: 'b', graceDays: 10, schedule: sched });
      expect(r2.period).toBe(10);
      expect(() => cmRemovePayment(r2.loan, 'a')).toThrow(/posteriores/);
    });
  });
  it('el pago va primero al interés y lo demás a capital', () => {
    const r = cmApplyPayment(loan(), { date: '2022-10-05', amount: '3000', ref: 'r1', graceDays: 10 });
    expect([r.period, r.interest, r.capital]).toEqual([1, '375.00', '2625.00']);
  });
  it('un pago menor que el interés no reduce capital', () => {
    const r = cmApplyPayment(loan(), { date: '2022-10-05', amount: '100', ref: 'r1', graceDays: 10 });
    expect([r.interest, r.capital, cmBalance(r.loan)]).toEqual(['100.00', '0.00', '30275.00']);
  });
  it('un pago dentro de la gracia se aplica a la cuota que acaba de vencer', () => {
    expect(cmPeriodFor(loan(), '2022-10-14', 10)).toBe(1);
    // Después de la gracia el pago es del mes siguiente (la 2), tenga o no pago la 1: la 1 se queda con su interés.
    expect(cmPeriodFor(loan(), '2022-10-20', 10)).toBe(2);
    const pagada = cmApplyPayment(loan(), { date: '2022-10-05', amount: '2707.75', ref: 'a', graceDays: 10 }).loan;
    expect(cmPeriodFor(pagada, '2022-10-20', 10)).toBe(2);
  });
  it('liquidación: saldo + interés completo del mes, aunque se pague a mitad', () => {
    const q = cmPayoff(loan(), '2022-09-20', 10);
    expect(q).toMatchObject({ period: 1, total: '30375.00', interest: '375.00' });
    const paid = cmApplyPayment(loan(), { date: '2022-09-20', amount: q.total, ref: 'x', graceDays: 10 });
    expect(cmBalance(paid.loan)).toBe('0.00');
  });
  it('no deja pagar más de lo que se debe', () => {
    expect(() => cmApplyPayment(loan(), { date: '2022-09-20', amount: '40000', ref: 'x', graceDays: 10 })).toThrow(/excede/);
  });
  it('anular un pago restaura el saldo y quita de la tabla los meses del final que quedan sin pagos', () => {
    const r = cmApplyPayment(loan(), { date: '2022-10-05', amount: '3000', ref: 'r1', graceDays: 10 });
    const sin = cmRemovePayment(r.loan, 'r1');
    expect(sin.lines).toEqual([]);
    expect(cmBalance(sin)).toBe('30000.00');
    // Al recalcular, el mes vuelve con su interés.
    expect(cmBalance(cmEnsureThrough(sin, '2022-10-06'))).toBe('30375.00');
    // Con un pago anterior vigente, la tabla queda hasta ese pago.
    let l = cmApplyPayment(loan(), { date: '2022-10-05', amount: '3000', ref: 'a', graceDays: 10 }).loan;
    // El 08-dic ya venció la cuota 3 (dentro de la gracia): la 2 quedó sin pago y capitaliza su interés.
    l = cmApplyPayment(l, { date: '2022-12-08', amount: '3000', ref: 'b', graceDays: 10 }).loan;
    expect(l.lines.map((x) => x.n)).toEqual([1, 2, 3]);
    expect(cmRemovePayment(l, 'b').lines.map((x) => x.n)).toEqual([1]);
  });
  it('General: paga el 5 % completo aunque devuelva a los pocos días', () => {
    const s = loan({ principal: '2000', monthly_rate: '0.05', installments: 1, first_due_date: '2026-03-10' });
    expect(cmPayoff(s, '2026-02-15', 0).total).toBe('2100.00');
  });
});

describe('atraso contra la tabla del pagaré', () => {
  const sched = cmSchedule({ principal: '30000', monthlyRate: '0.0125', installments: 12, firstDueDate: '2022-10-06' });
  it('al día si pagó las cuotas vencidas', () => {
    let l = loan();
    l = cmApplyPayment(l, { date: '2022-10-05', amount: '2707.75', ref: 'a', graceDays: 5 }).loan;
    const s = cmStatus(l, sched, '2022-10-20', 5);
    expect([s.overdue_days, s.arrears]).toEqual([0, '0.00']);
  });
  it('dos cuotas sin pagar → atraso desde la primera', () => {
    const s = cmStatus(loan(), sched, '2022-11-20', 5);
    expect(s.overdue_installments).toBe(2);
    expect(s.overdue_days).toBe(45);
    expect(s.arrears).toBe('5415.50');
  });
});

describe('plan vigente: la cuota se recalcula con pagos mayores o menores', () => {
  const sched = cmSchedule({ principal: '30000', monthlyRate: '0.0125', installments: 12, firstDueDate: '2022-10-06' });
  const pay = (l: CmLoan, date: string, amount: string) => cmApplyPayment(l, { date, amount, ref: `${date}:${amount}`, graceDays: 5 }).loan;
  it('el pago exacto marca la cuota y no cambia las siguientes', () => {
    const { rows, events } = cmPlan(pay(loan(), '2022-10-05', '2707.75'), sched);
    expect(rows[0]).toMatchObject({ closed: true, adjust: null, credited: '2707.75' });
    expect(rows[1]!.payment).toBe('2707.75');
    expect(events[0]).toMatchObject({ interest: '375.00', capital: '2332.75', balance: '27667.25', new_cuota: null, covers: [1] });
  });
  it('un pago mayor baja la cuota de los meses que faltan (mismo plazo)', () => {
    const { rows, events } = cmPlan(pay(loan(), '2022-10-05', '5000'), sched);
    expect(rows[0]).toMatchObject({ closed: true, adjust: 'MAYOR' });
    expect(rows[1]!.opening_balance).toBe('25375.00');
    expect(events[0]!.new_cuota).toBe(cmCuota('25375.00', '0.0125', 11));
    expect(Number(rows[1]!.payment)).toBeLessThan(2707.75);
    expect(rows[11]!.closing_balance).toBe('0.00');
  });
  it('un pago menor sube la cuota de los meses que faltan y la cuota queda atendida', () => {
    const l = pay(loan(), '2022-10-05', '1000');
    const { rows } = cmPlan(l, sched);
    expect(rows[0]).toMatchObject({ closed: true, adjust: 'MENOR' });
    expect(rows[1]!.payment).toBe(cmCuota('29375.00', '0.0125', 11));
    expect(cmStatus(l, sched, '2022-10-20', 5)).toMatchObject({ arrears: '0.00', overdue_days: 0, next_due: { n: 2, payment: rows[1]!.payment } });
  });
  it('dos pagos en el mismo mes: la cuota se recalcula con el total', () => {
    const l = pay(pay(loan(), '2022-10-01', '1000'), '2022-10-05', '1707.75');
    const { rows, events } = cmPlan(l, sched);
    expect(rows[0]).toMatchObject({ credited: '2707.75', adjust: null });
    expect(rows[1]!.payment).toBe(cmCuota('27667.25', '0.0125', 11));
    expect(events.map((e) => e.new_cuota !== null)).toEqual([true, true]);
  });
  it('un pago atrasado cubre primero las cuotas vencidas; si no alcanza, sigue en atraso', () => {
    const l = pay(loan(), '2022-11-20', '2707.75');
    const { rows } = cmPlan(l, sched);
    expect(rows[0]).toMatchObject({ closed: true, credited: '2707.75' });
    expect(rows[1]).toMatchObject({ closed: false, credited: '0.00' });
    const s = cmStatus(l, sched, '2022-11-20', 5);
    expect([s.overdue_installments, s.arrears]).toEqual([1, '2707.75']);
  });
  it('anular el pago devuelve la cuota original', () => {
    const l = cmRemovePayment(pay(loan(), '2022-10-05', '5000'), '2022-10-05:5000');
    expect(cmPlan(l, sched).rows[1]!.payment).toBe('2707.75');
  });
});

describe('préstamo entregado por partes (decisión del 4-dic-2026)', () => {
  // Aprobado por más, se entregan L 30,000 el 10-ene-2026 a 12 meses (primera cuota el 10-feb) y L 20,000 el 25-feb.
  const base = (): CmLoan => loan({ first_due_date: '2026-02-10' });
  const sched = cmSchedule({ principal: '30000', monthlyRate: '0.0125', installments: 12, firstDueDate: '2026-02-10' });
  const pay = (l: CmLoan, date: string, amount: string) => cmApplyPayment(l, { date, amount, ref: `${date}:${amount}`, graceDays: 10, schedule: sched }).loan;
  const draw = (l: CmLoan, date: string, amount: string) => cmApplyDraw(l, { date, amount, ref: `ENT-${date}` });

  it('la entrega suma al saldo desde su día: ese mes paga interés por días y desde el siguiente el mes completo', () => {
    const l1 = pay(base(), '2026-02-10', '2707.75');
    expect(cmDrawPeriod(l1, '2026-02-25')).toBe(2);
    const r = draw(l1, '2026-02-25', '20000');
    // 20,000 × 1.25 % / 30 × 13 días (25-feb al 10-mar) = 108.33; el saldo de antes paga su mes completo (345.84).
    expect([r.period, r.days, r.interest, r.newInterest]).toEqual([2, 13, '108.33', '454.17']);
    expect(r.loan.lines[1]).toMatchObject({ n: 2, opening: '27667.25', interest: '454.17', drawn: '20000.00', paid: '0.00', closing: '48121.42' });
    // Al mes siguiente el interés es sobre todo lo entregado.
    const later = cmEnsureThrough(pay(r.loan, '2026-03-10', '2816.08'), '2026-04-10');
    expect(later.lines[1]!.closing).toBe('45305.34');
    expect(later.lines[2]).toMatchObject({ opening: '45305.34', interest: '566.32' });
    expect(cmBalance(r.loan)).toBe('48121.42');
  });

  it('el plazo no cambia: la cuota de ese mes suma el interés por días y las siguientes se recalculan con el saldo nuevo', () => {
    const l = draw(pay(base(), '2026-02-10', '2707.75'), '2026-02-25', '20000').loan;
    const { rows } = cmPlan(l, sched);
    expect(rows).toHaveLength(12);
    expect(rows[1]).toMatchObject({ interest: '454.17', payment: '2816.08', closing_balance: '45305.34' });
    expect(rows[2]!.payment).toBe(cmCuota('45305.34', '0.0125', 10));
    expect(rows[11]).toMatchObject({ due_date: sched[11]!.due_date, closing_balance: '0.00' });
    // Pagar la cuota nueva deja al día y no la vuelve a mover.
    const paid = pay(l, '2026-03-10', '2816.08');
    const after = cmPlan(paid, sched).rows;
    expect(after[1]).toMatchObject({ closed: true, adjust: null });
    expect(after[2]!.payment).toBe(rows[2]!.payment);
    expect(cmStatus(paid, sched, '2026-03-15', 10)).toMatchObject({ balance: '45305.34', arrears: '0.00' });
  });

  it('para cancelar se cobra lo entregado con el interés del mes en curso', () => {
    const l = draw(pay(base(), '2026-02-10', '2707.75'), '2026-02-25', '20000').loan;
    expect(cmPayoff(l, '2026-03-01', 10, sched).total).toBe('48121.42');
  });

  it('la entrega del día del vencimiento no paga días ese mes; antes de la primera cuota también cuenta por días', () => {
    const onDue = draw(base(), '2026-03-10', '10000');
    expect([onDue.period, onDue.days, onDue.interest]).toEqual([2, 0, '0.00']);
    const early = draw(base(), '2026-01-25', '10000');
    // 25-ene al 10-feb: 16 días.
    expect([early.period, early.days, early.interest]).toEqual([1, 16, '66.67']);
    expect(early.loan.lines[0]).toMatchObject({ opening: '30000.00', interest: '441.67', drawn: '10000.00', closing: '40441.67' });
  });

  it('después de la entrega debe quedar al menos un mes completo del plazo', () => {
    expect(() => draw(base(), '2026-12-15', '1000')).toThrow(/al menos un mes completo/);
    expect(() => draw(base(), '2026-11-10', '1000')).not.toThrow();
  });

  it('anular un pago no borra la fila de la entrega; anular la entrega la quita y reversa su interés', () => {
    const l = draw(pay(base(), '2026-02-10', '2707.75'), '2026-02-25', '20000').loan;
    const paid = pay(l, '2026-03-05', '1000');
    expect(() => cmRemoveDraw(paid, 'ENT-2026-02-25')).toThrow(/Hay pagos registrados desde esta entrega/);
    const back = cmRemovePayment(paid, '2026-03-05:1000');
    expect(back.lines[1]).toMatchObject({ drawn: '20000.00', paid: '0.00', closing: '48121.42' });
    const r = cmRemoveDraw(back, 'ENT-2026-02-25');
    expect(r.newInterest).toBe('-454.17');
    expect(r.loan.lines).toHaveLength(1);
    expect(r.loan.draws).toEqual([]);
    expect(cmPlan(r.loan, sched).rows[1]!.payment).toBe('2707.75');
  });
});

describe('dividendos (método diario de la directiva)', () => {
  it('reproduce el cálculo de Aleyda Romero, 9-may-2025 al 9-ene-2026', () => {
    const flows = ['2025-06-11', '2025-06-27', '2025-07-28', '2025-08-25', '2025-10-07', '2025-11-05', '2025-12-03', '2025-12-23'].map((date) => ({ date, amount: '500' }));
    const r = cmDividendDetail({ opening: '68273.20', flows, start: '2025-05-09', end: '2026-01-09', monthlyRate: '0.0125' });
    expect(r.lines[0]).toMatchObject({ days: 245 });
    expect(r.lines[1]).toMatchObject({ days: 212 });
    // La hoja trunca algunos centavos a mano (7,161.82); el sistema redondea cada renglón.
    expect(Math.abs(Number(r.total) - 7161.82)).toBeLessThan(0.05);
  });
  it('ajuste proporcional a la utilidad real, con total exacto', () => {
    const d = cmDistribute([{ id: 'a', theoretical: '3938.63' }, { id: 'b', theoretical: '875.00' }, { id: 'c', theoretical: '1000.00' }], '5000.00');
    expect(d.distributed).toBe('5000.00');
    expect(d.surplus).toBe('0.00');
    expect(Number(d.rows.find((r) => r.id === 'b')!.adjusted)).toBeCloseTo(752.52, 1);
  });
  it('si la utilidad supera lo teórico, queda excedente', () => {
    const d = cmDistribute([{ id: 'a', theoretical: '100.00' }], '150.00');
    expect([d.distributed, d.surplus, d.factor]).toEqual(['100.00', '50.00', '1']);
  });
});
