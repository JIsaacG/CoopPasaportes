import { describe, expect, it } from 'vitest';
import { DEMO_PROOF } from './seed/seed.js';
import { makeHarness } from './testkit.js';

type Any = Record<string, any>;
const TODAY = '2026-10-16';

/** Préstamo con método coopasaportes al 2 % mensual (24 % anual) sobre saldo, como el aportaciones. */
const PRODUCT = {
  product_code: 'NORMAL', name: 'Préstamo coopasaportes 2 % (prueba)', annual_nominal_rate: '0.24', minimum_principal: '500.00', maximum_principal: '50000.00',
  minimum_installments: 1, maximum_installments: 24, repayment_frequency: 'MONTHLY', amortization_method: 'LEVEL_PAYMENT', interest_basis: 'MENSUAL_SALDO',
  late_interest: { enabled: false, annual_nominal_rate: null, grace_days: null, allow_concurrent_ordinary_interest: false },
  fees: [], max_active_loans_per_member: null, guarantee_pct_of_contributions: null, approval_reference: 'Prueba', currency: 'HNL'};

async function setup() {
  const h = await makeHarness();
  const t = await h.login();
  const get = async (url: string) => (await h.call(t, 'GET', url)).body.data;
  const post = async (url: string, body: unknown = {}) => h.call(t, 'POST', url, body);
  let p = (await post('/products', PRODUCT)).body.data;
  p = (await post(`/products/${p.id}/approve`)).body.data;
  p = (await post(`/products/${p.id}/activate`, { effective_from: TODAY })).body.data;
  const member = ((await get('/members')) as Any[]).find((x) => x.code === 'AF-0003')!;
  const cuenta = ((await get('/accounts')) as Any[]).find((a) => a.code === 'NORMAL')!;
  return { h, t, get, post, product: p, member, cuenta };
}

describe('carga histórica de préstamos (solo gerencia)', () => {
  it('registra el préstamo desembolsado en su fecha real, con el pagaré del sistema; el pago mayor recalcula y los meses sin pago quedan atrasados', async () => {
    const s = await setup();
    const body = { product_id: s.product.id, member_id: s.member.id, principal: '15000.00', installments: 9, disbursement_date: '2026-02-05', account_id: s.cuenta.id, purpose: 'Préstamo aportaciones (carga histórica)', idempotency_key: 'hist-loan-0001' };

    // Caja no puede: solo gerencia.
    const op = await s.h.login('operador.demo', 'Operador2026#demo');
    expect((await s.h.call(op, 'POST', '/loans/historical', { ...body, idempotency_key: 'hist-loan-op01' })).status).toBe(403);
    // Fecha futura: rechazada.
    const fut = await s.post('/loans/historical', { ...body, disbursement_date: '2026-10-17', idempotency_key: 'hist-loan-fut1' });
    expect(fut.status).toBe(422);
    expect(fut.body.code).toBe('FUTURE_DATE');

    const before = (await s.get('/accounts')).find((a: Any) => a.id === s.cuenta.id).balance;
    const r = await s.post('/loans/historical', body);
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    const loan = r.body.data;
    expect(loan).toMatchObject({ status: 'DESEMBOLSADO', origin: 'IMPORTADO', disbursement_date: '2026-02-05', disbursement_account_id: s.cuenta.id, principal: '15000.00', installments: 9 });
    expect(loan.number).toMatch(/^PR-2026-\d{4}$/);
    // Pagaré: cuota nivelada 15000 / ((1 − 1.02^−9) / 0.02) = 1837.73; primer interés 15000 × 2 % = 300; primera cuota un mes después.
    expect(loan.schedule[0]).toMatchObject({ due_date: '2026-03-05', payment: '1837.73', interest: '300.00', capital: '1537.73', closing_balance: '13462.27' });
    expect(loan.schedule).toHaveLength(9);
    expect(loan.schedule[8].closing_balance).toBe('0.00');
    const after = (await s.get('/accounts')).find((a: Any) => a.id === s.cuenta.id).balance;
    expect((Number(before) - Number(after)).toFixed(2)).toBe('15000.00');

    // Reintento con la misma clave: misma respuesta; otra clave con los mismos datos: duplicado.
    expect((await s.post('/loans/historical', body)).body.data.id).toBe(loan.id);
    const dup = await s.post('/loans/historical', { ...body, idempotency_key: 'hist-loan-0002' });
    expect(dup.status).toBe(409);
    expect(dup.body.code).toBe('HISTORICAL_DUPLICATE');

    // Pago mayor que la cuota (1966.66) con fecha pasada: primero el interés, el resto a capital, y se recalculan las siguientes.
    const rec = await s.post('/receipts', { member_id: s.member.id, business_date: '2026-03-12', account_id: s.cuenta.id, method: 'DEPOSITO', proof_data_url: DEMO_PROOF, lines: [{ type: 'LOAN', loan_id: loan.id, amount: '1966.66' }], idempotency_key: 'hist-pay-0001' });
    expect(rec.status, JSON.stringify(rec.body)).toBe(200);
    expect(rec.body.data.allocations).toEqual([
      { loan_id: loan.id, component: 'INTEREST', amount: '300.00', period: 1 },
      { loan_id: loan.id, component: 'CAPITAL', amount: '1666.66', period: 1 }]);
    const view = await s.get(`/loans/${loan.id}`);
    expect(view.ledger[0]).toMatchObject({ n: 1, opening: '15000.00', interest: '300.00', paid: '1966.66', closing: '13333.34' });
    expect(view.payments[0]).toMatchObject({ balance: '13333.34', covers: [1] });
    expect(Number(view.payments[0].new_cuota)).toBeLessThan(1837.73);
    expect(view.plan[1].opening_balance).toBe('13333.34');
    // Sin más pagos hasta hoy: varias cuotas atrasadas, con el interés sumado al saldo (interés sobre interés).
    expect(view.summary.coop.overdue_installments).toBeGreaterThan(1);
    expect(Number(view.summary.outstanding)).toBeGreaterThan(13333.34);
  });

  it('cuotas vencidas sin pago: el pago va al mes en curso y no se pierde el interés de los meses sin pago', async () => {
    const s = await setup();
    // L 3,000 al 2 % en 3 cuotas (16-ago, 16-sep y 16-oct); al 16-oct agosto y septiembre están vencidas y sin pago.
    const r = await s.post('/loans/historical', { product_id: s.product.id, member_id: s.member.id, principal: '3000.00', installments: 3, disbursement_date: '2026-07-16', account_id: s.cuenta.id, purpose: 'Prueba', idempotency_key: 'hist-vieja-01' });
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    const loan = r.body.data;
    expect(loan.schedule.map((x: Any) => x.payment)).toEqual(['1040.26', '1040.26', '1040.27']);
    const view = await s.get(`/loans/${loan.id}`);
    expect(view.summary.coop.oldest_due).toEqual({ n: 1, due_date: '2026-08-16', amount: '1040.26' });
    expect(view.summary.coop.arrears).toBe('2080.52');

    // El devengo guarda los meses vencidos sin pago con su interés capitalizado (60.00 + 61.20 + 62.42).
    expect((await s.post('/jobs/accrue', {})).status).toBe(200);
    const accrued = ((await s.get('/journal')) as Any[]).find((x) => x.description === `Interés capitalizado ${loan.number}`)!;
    expect(accrued.lines.map((x: Any) => x.debit)).toContain('183.62');
    const pay = (amount: string, key: string) => s.post('/receipts', { member_id: s.member.id, business_date: TODAY, account_id: s.cuenta.id, method: 'EFECTIVO', lines: [{ type: 'LOAN', loan_id: loan.id, amount }], idempotency_key: key });
    // El 16-oct (dentro de la gracia de octubre) el pago es de octubre: agosto y septiembre se quedan sin pago, con su interés.
    const a = await pay('1040.26', 'hist-vieja-p1');
    expect(a.status, JSON.stringify(a.body)).toBe(200);
    expect(a.body.data.allocations).toEqual([
      { loan_id: loan.id, component: 'INTEREST', amount: '62.42', period: 3 },
      { loan_id: loan.id, component: 'CAPITAL', amount: '977.84', period: 3 }]);
    // No se reversa interés: lo causado por los meses sin pago se queda en el ingreso.
    const journal = (await s.get('/journal')) as Any[];
    expect(journal.some((x) => x.description === 'Interés recalculado (préstamos coopasaportes)')).toBe(false);
    const v1 = await s.get(`/loans/${loan.id}`);
    expect(v1.ledger.map((x: Any) => [x.n, x.opening, x.interest, x.paid, x.closing])).toEqual([
      [1, '3000.00', '60.00', '0.00', '3060.00'], [2, '3060.00', '61.20', '0.00', '3121.20'], [3, '3121.20', '62.42', '1040.26', '2143.36']]);
    // En el pagaré el pago cubrió primero agosto; falta septiembre.
    expect(v1.summary.coop.oldest_due).toEqual({ n: 2, due_date: '2026-09-16', amount: '1040.26' });

    // Lo que cancela es el saldo vivo del mes en curso, y el pago queda en esa fila.
    expect((await s.get(`/loans/${loan.id}/payoff?date=${TODAY}`)).total).toBe('2143.36');
    const b = await pay('2143.36', 'hist-vieja-p2');
    expect(b.status, JSON.stringify(b.body)).toBe(200);
    expect(b.body.data.allocations.map((x: Any) => [x.component, x.amount, x.period])).toEqual([['CAPITAL', '2143.36', 3]]);
    expect((await s.get(`/loans/${loan.id}`)).status).toBe('CANCELADO_POR_PAGO');
    const doc = await s.get(`/receipts/${b.body.data.id}/document`);
    expect(doc.rows[0].loan).toMatchObject({ period: 3, periods: [3] });

    // Anular quita ese pago y el préstamo vuelve a deber el saldo vivo.
    expect((await s.post(`/receipts/${b.body.data.id}/reverse`, { reason: 'Prueba del mes en curso' })).status).toBe(200);
    const v2 = await s.get(`/loans/${loan.id}`);
    expect(v2.status).toBe('DESEMBOLSADO');
    expect(v2.summary.coop.oldest_due).toEqual({ n: 2, due_date: '2026-09-16', amount: '1040.26' });
    expect(v2.summary.coop.payoff).toBe('2143.36');
  });

  it('rechaza productos que no usan el método coopasaportes', async () => {
    const s = await setup();
    const french = (await s.get('/products') as Any[]).find((p) => p.status === 'ACTIVE' && p.interest_basis !== 'MENSUAL_SALDO');
    if (!french) return;
    const r = await s.post('/loans/historical', { product_id: french.id, member_id: s.member.id, principal: '5000.00', installments: 6, disbursement_date: '2026-04-12', account_id: s.cuenta.id, purpose: 'Prueba', idempotency_key: 'hist-loan-fr01' });
    expect(r.status).toBe(422);
    expect(r.body.code).toBe('HISTORICAL_COOP_ONLY');
  });

  it('excedente histórico: el último pago se registra tal cual se entregó y lo de más queda como sobrante en esa cuota', async () => {
    const s = await setup();
    const r = await s.post('/loans/historical', { product_id: s.product.id, member_id: s.member.id, principal: '3000.00', installments: 3, disbursement_date: '2026-07-16', account_id: s.cuenta.id, purpose: 'Prueba', idempotency_key: 'hist-exc-01' });
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    const loan = r.body.data;
    const pay = (date: string, amount: string, extra: Any, key: string, tok = s.t) => s.h.call(tok, 'POST', '/receipts', { member_id: s.member.id, business_date: date, account_id: s.cuenta.id, method: 'DEPOSITO', proof_data_url: DEMO_PROOF, lines: [{ type: 'LOAN', loan_id: loan.id, amount, ...extra }], idempotency_key: key });
    expect((await pay('2026-08-16', '1040.26', { period: 1 }, 'hist-exc-p1')).status).toBe(200);
    expect((await pay('2026-09-16', '1040.26', { period: 2 }, 'hist-exc-p2')).status).toBe(200);

    // Sin la marca, lo de más se rechaza como siempre; la marca exige la cuota y solo gerencia la usa.
    const plain = await pay(TODAY, '1090.27', { period: 3 }, 'hist-exc-x1');
    expect(plain.status).toBe(422);
    expect(plain.body.code).toBe('EXCESS_NOT_ALLOWED');
    const noPeriod = await pay(TODAY, '1090.27', { historical_surplus: true }, 'hist-exc-x2');
    expect(noPeriod.status).toBe(422);
    expect(noPeriod.body.code).toBe('SURPLUS_NEEDS_PERIOD');
    const op = await s.h.login('operador.demo', 'Operador2026#demo');
    expect((await pay(TODAY, '1090.27', { period: 3, historical_surplus: true }, 'hist-exc-x3', op)).status).toBe(403);

    const before = (await s.get('/accounts')).find((a: Any) => a.id === s.cuenta.id).balance;
    const last = await pay(TODAY, '1090.27', { period: 3, historical_surplus: true }, 'hist-exc-p3');
    expect(last.status, JSON.stringify(last.body)).toBe(200);
    expect(last.body.data.total).toBe('1090.27');
    expect(last.body.data.allocations).toEqual([
      { loan_id: loan.id, component: 'INTEREST', amount: '20.40', period: 3 },
      { loan_id: loan.id, component: 'CAPITAL', amount: '1019.87', period: 3 },
      { loan_id: loan.id, component: 'SURPLUS', amount: '50.00', period: 3 }]);
    // Entra a la cuenta todo lo entregado; los 50.00 van al ingreso de sobrantes y el préstamo queda cancelado.
    expect((Number((await s.get('/accounts')).find((a: Any) => a.id === s.cuenta.id).balance) - Number(before)).toFixed(2)).toBe('1090.27');
    const je = ((await s.get('/journal')) as Any[]).find((x) => x.description.startsWith(`Recibo ${last.body.data.folio}`))!;
    expect(je.lines.find((x: Any) => x.account === 'INGRESO_SOBRANTES_DE_PAGO')?.credit).toBe('50.00');
    const view = await s.get(`/loans/${loan.id}`);
    expect(view.status).toBe('CANCELADO_POR_PAGO');
    expect(view.ledger[2]).toMatchObject({ n: 3, paid: '1040.27', closing: '0.00' });

    // Al anular el recibo, el préstamo vuelve a deberse y se puede registrar otra vez.
    expect((await s.post(`/receipts/${last.body.data.id}/reverse`, { reason: 'Prueba del excedente' })).status).toBe(200);
    expect((await s.get(`/loans/${loan.id}`)).status).toBe('DESEMBOLSADO');
  });
});
