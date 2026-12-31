/**
 * Préstamo entregado por partes (decisión del 4-dic-2026, falta de capital): se aprueba el monto completo, se entrega una
 * parte y el resto cuando hay dinero. El plazo se fija al principio y todo se calcula sobre lo entregado. Datos ficticios.
 * Corre con documentos y con PostgreSQL (TEST_STORE=postgres).
 */
import { describe, expect, it } from 'vitest';
import { makeHarness } from './testkit.js';

type Any = Record<string, any>;
const TODAY = '2026-10-16';

const COOP_PRODUCT = {
  product_code: 'NORMAL', name: 'Préstamo coopasaportes (prueba)', annual_nominal_rate: '0.0125', minimum_principal: '1000.00', maximum_principal: '300000.00',
  minimum_installments: 1, maximum_installments: 84, repayment_frequency: 'MONTHLY', amortization_method: 'LEVEL_PAYMENT', interest_basis: 'MENSUAL_SALDO',
  late_interest: { enabled: false, annual_nominal_rate: null, grace_days: null, allow_concurrent_ordinary_interest: false },
  fees: [], max_active_loans_per_member: null, guarantee_pct_of_contributions: null, approval_reference: 'Acta No. 5', currency: 'HNL'};

async function setup() {
  const h = await makeHarness();
  const t = await h.login();
  const op = await h.login('operador.demo', 'Operador2026#demo');
  const get = async (url: string, token = t) => (await h.call(token, 'GET', url)).body.data;
  const post = async (url: string, body: unknown = {}, token = t) => h.call(token, 'POST', url, body);
  let p = (await post('/products', COOP_PRODUCT)).body.data;
  p = (await post(`/products/${p.id}/approve`)).body.data;
  p = (await post(`/products/${p.id}/activate`, { effective_from: TODAY })).body.data;
  const member = ((await get('/members')) as Any[]).find((x) => x.code === 'AF-0003')!;
  const cuenta = ((await get('/accounts')) as Any[]).find((a) => a.code === 'NORMAL')!;
  const balance = async () => ((await get('/accounts')) as Any[]).find((a) => a.id === cuenta.id)!.balance as string;
  const setDay = async (day: string) => expect((await h.call(t, 'PUT', '/settings', { demo_as_of: day })).status).toBe(200);
  // Aprobado por L 8,000 a 12 meses; caja registra la solicitud y gerencia la aprueba.
  const approved = async (key: string, principal = '8000.00', installments = 12) => {
    const req = await post('/loans', { product_id: p.id, member_id: member.id, principal, installments, disbursement_date: TODAY, purpose: 'Prueba', idempotency_key: key }, op);
    expect(req.status, JSON.stringify(req.body)).toBe(200);
    expect((await post(`/loans/${req.body.data.id}/approve`)).status).toBe(200);
    return req.body.data.id as string;
  };
  const cartera = async (): Promise<number | null> => {
    if (!h.owner) return null;
    const [r] = await h.owner.query<Any>("SELECT segun_registros::text AS v FROM coopasaportes.reconciliation WHERE cuenta = 'CARTERA_CREDITOS'");
    return Number(r!.v);
  };
  return { h, t, op, get, post, member, cuenta, balance, setDay, approved, cartera };
}

describe('préstamo entregado por partes', () => {
  it('se aprueba todo, se entrega una parte y después otra: interés por días ese mes, cuota recalculada y mismo plazo', async () => {
    const s = await setup();
    const id = await s.approved('draw-loan-0001');
    const before = Number(await s.balance());
    const carteraBefore = await s.cartera();

    // No más de lo aprobado.
    const tooMuch = await s.post(`/loans/${id}/disburse`, { account_id: s.cuenta.id, amount: '8000.01' });
    expect([tooMuch.status, tooMuch.body.code]).toEqual([422, 'AMOUNT_EXCEEDS_APPROVED']);

    const d = await s.post(`/loans/${id}/disburse`, { account_id: s.cuenta.id, amount: '3000.00' });
    expect(d.status, JSON.stringify(d.body)).toBe(200);
    const loan = d.body.data as Any;
    expect(loan.principal).toBe('8000.00');
    expect(loan.draws).toHaveLength(1);
    expect(loan.draws[0]).toMatchObject({ seq: 1, date: TODAY, amount: '3000.00', period: 0, account_id: s.cuenta.id });
    // El pagaré es por lo entregado, con el plazo aprobado.
    expect(loan.schedule).toHaveLength(12);
    expect(loan.schedule[0]).toMatchObject({ opening_balance: '3000.00', interest: '37.50', due_date: '2026-11-16' });
    expect((Number(before) - Number(await s.balance())).toFixed(2)).toBe('3000.00');
    if (carteraBefore !== null) expect(((await s.cartera())! - carteraBefore).toFixed(2)).toBe('3000.00');

    let view = await s.get(`/loans/${id}`);
    expect(view.delivery).toEqual({ approved: '8000.00', delivered: '3000.00', pending: '5000.00' });
    expect(view.summary.outstanding).toBe('3000.00');
    let funds = await s.get('/funds');
    expect(funds.pending_deliveries).toEqual([expect.objectContaining({ loan_id: id, approved: '8000.00', delivered: '3000.00', pending: '5000.00', deadline: loan.schedule[10].due_date })]);

    // 1-dic: entrega L 2,000 (cuota 2, que vence el 16-dic: 15 días × 1.25 % / 30 = L 12.50).
    await s.setDay('2026-12-01');
    const over = await s.post(`/loans/${id}/draws`, { account_id: s.cuenta.id, amount: '5000.01' });
    expect([over.status, over.body.code]).toEqual([422, 'AMOUNT_EXCEEDS_PENDING']);
    const mid = Number(await s.balance());
    const dr = await s.post(`/loans/${id}/draws`, { account_id: s.cuenta.id, amount: '2000.00' });
    expect(dr.status, JSON.stringify(dr.body)).toBe(200);
    expect(dr.body.data.draws[1]).toMatchObject({ seq: 2, date: '2026-12-01', amount: '2000.00', period: 2, interest: '12.50' });
    expect((mid - Number(await s.balance())).toFixed(2)).toBe('2000.00');
    if (carteraBefore !== null) expect(((await s.cartera())! - carteraBefore).toFixed(2)).toBe('5000.00');

    view = await s.get(`/loans/${id}`);
    expect(view.delivery).toEqual({ approved: '8000.00', delivered: '5000.00', pending: '3000.00' });
    // El mes 1 (sin pago) capitaliza su interés; el mes 2 paga el saldo completo y los días de lo entregado.
    expect(view.ledger[0]).toMatchObject({ n: 1, opening: '3000.00', interest: '37.50', closing: '3037.50' });
    expect(view.ledger[1]).toMatchObject({ n: 2, opening: '3037.50', interest: '50.47', drawn: '2000.00', closing: '5087.97' });
    expect(view.summary.outstanding).toBe('5087.97');
    // Mismo plazo: 12 cuotas y la misma fecha final; la cuota 2 lleva los días y las siguientes se recalculan.
    expect(view.plan).toHaveLength(12);
    expect(view.plan[11].due_date).toBe(loan.schedule[11].due_date);
    expect(view.plan[11].closing_balance).toBe('0.00');
    expect(Number(view.plan[1].payment)).toBeCloseTo(Number(loan.schedule[1].payment) + 12.5, 2);
    expect(Number(view.plan[2].payment)).toBeGreaterThan(Number(loan.schedule[2].payment));

    // Asientos: la entrega sale de la cuenta a la cartera y el interés que entra a la tabla es ingreso.
    const journal = (await s.get('/journal')) as Any[];
    const entrega = journal.find((e) => e.description === `Entrega 2 ${loan.number}`)!;
    expect(entrega.lines.map((x: Any) => [x.account, x.debit, x.credit])).toEqual([['CARTERA_CREDITOS', '2000.00', '0.00'], ['TESORERIA:NORMAL', '0.00', '2000.00']]);
    const interes = journal.find((e) => e.description === `Interés del período al entregar (${loan.number})`)!;
    expect(interes.lines.find((x: Any) => x.account === 'INGRESO_INTERESES').credit).toBe('87.97');

    funds = await s.get('/funds');
    expect(funds.pending_deliveries[0]).toMatchObject({ loan_id: id, delivered: '5000.00', pending: '3000.00', last_draw_date: '2026-12-01' });

    // La colocación cuenta cada entrega en su fecha.
    const placed = await s.get('/reports/loans-placed?area=general&year=2026');
    const mine = (placed.rows as Any[]).filter((r) => r.number.startsWith(loan.number));
    expect(mine.map((r) => [r.date, r.amount, r.number])).toEqual([[TODAY, '3000.00', loan.number], ['2026-12-01', '2000.00', `${loan.number} (entrega 2)`]]);
    // Intereses generados: sobre lo entregado (lo que falta cobrar hoy menos lo entregado).
    const interest = await s.get('/reports/loan-interest?area=general&year=2026');
    const row = (interest.loans as Any[]).find((r) => r.id === id)!;
    expect(row.principal).toBe('5000.00');
    expect(row.interest).toBe((Number(row.due) - 5000).toFixed(2));

    // En la base: cada entrega con su asiento, la fila de la tabla real con lo entregado.
    if (s.h.owner) {
      const rows = await s.h.owner.query<Any>('SELECT seq, period, amount::text AS amount, interest::text AS interest FROM coopasaportes.loan_draw WHERE loan_id = $1 ORDER BY seq', [id]);
      expect(rows).toEqual([{ seq: 1, period: 0, amount: '3000.00', interest: '0.00' }, { seq: 2, period: 2, amount: '2000.00', interest: '12.50' }]);
      const [line] = await s.h.owner.query<Any>('SELECT drawn::text AS drawn FROM coopasaportes.loan_ledger_line WHERE loan_id = $1 AND n = 2', [id]);
      expect(line!.drawn).toBe('2000.00');
    }
  });

  it('anular la última entrega (solo gerencia, sin pagos desde ese día) y dejar de entregar lo que falta', async () => {
    const s = await setup();
    const id = await s.approved('draw-loan-0002');
    expect((await s.post(`/loans/${id}/disburse`, { account_id: s.cuenta.id, amount: '3000.00' })).status).toBe(200);
    // La primera entrega es el desembolso: no hay nada que anular.
    const none = await s.post(`/loans/${id}/draws/reverse`, { reason: 'Registrada por error en la prueba' });
    expect([none.status, none.body.code]).toEqual([409, 'NO_DRAW_TO_REVERSE']);

    await s.setDay('2026-12-01');
    const before = Number(await s.balance());
    expect((await s.post(`/loans/${id}/draws`, { account_id: s.cuenta.id, amount: '2000.00' })).status).toBe(200);

    // Con un pago después de la entrega no se anula; anulado el recibo, sí.
    await s.setDay('2026-12-05');
    const rec = await s.post('/receipts', { member_id: s.member.id, business_date: '2026-12-05', account_id: s.cuenta.id, method: 'EFECTIVO', lines: [{ type: 'LOAN', loan_id: id, amount: '100.00' }], idempotency_key: 'draw-pay-0001' });
    expect(rec.status, JSON.stringify(rec.body)).toBe(200);
    const blocked = await s.post(`/loans/${id}/draws/reverse`, { reason: 'Registrada por error en la prueba' });
    expect([blocked.status, blocked.body.code]).toEqual([422, 'REVERSAL_BLOCKED']);
    expect((await s.post(`/receipts/${rec.body.data.id}/reverse`, { reason: 'Prueba de la entrega' })).status).toBe(200);
    // La fila de la entrega sigue en la tabla real.
    expect((await s.get(`/loans/${id}`)).ledger[1]).toMatchObject({ drawn: '2000.00', paid: '0.00' });

    // Caja no anula entregas.
    const byOp = await s.post(`/loans/${id}/draws/reverse`, { reason: 'Registrada por error en la prueba' }, s.op);
    expect(byOp.status).toBe(403);
    const short = await s.post(`/loans/${id}/draws/reverse`, { reason: 'corto' });
    expect(short.status).toBe(400);
    const rv = await s.post(`/loans/${id}/draws/reverse`, { reason: 'Registrada por error en la prueba' });
    expect(rv.status, JSON.stringify(rv.body)).toBe(200);
    expect(rv.body.data.draws[1].reversal).toMatchObject({ reason: 'Registrada por error en la prueba' });
    expect(Number(await s.balance()).toFixed(2)).toBe(before.toFixed(2));
    let view = await s.get(`/loans/${id}`);
    expect(view.delivery).toEqual({ approved: '8000.00', delivered: '3000.00', pending: '5000.00' });
    expect(view.ledger.some((l: Any) => l.drawn)).toBe(false);
    expect(view.summary.outstanding).toBe('3037.50');
    const journal = (await s.get('/journal')) as Any[];
    const espejo = journal.find((e) => e.description.startsWith(`Anulación de la entrega 2 ${view.number}`) && e.reverses)!;
    expect(espejo.lines.map((x: Any) => [x.account, x.debit, x.credit])).toEqual([['CARTERA_CREDITOS', '0.00', '2000.00'], ['TESORERIA:NORMAL', '2000.00', '0.00']]);

    // Una entrega nueva después de anular lleva el número siguiente.
    const again = await s.post(`/loans/${id}/draws`, { account_id: s.cuenta.id, amount: '1000.00' });
    expect(again.status, JSON.stringify(again.body)).toBe(200);
    expect(again.body.data.draws.map((d: Any) => [d.seq, Boolean(d.reversal)])).toEqual([[1, false], [2, true], [3, false]]);

    // Dejar de entregar lo que falta: con motivo, sin vuelta atrás; sale de los compromisos.
    const close = await s.post(`/loans/${id}/draws/close`, { reason: 'La cooperativa no tendrá capital este año' });
    expect(close.status, JSON.stringify(close.body)).toBe(200);
    expect(close.body.data.draws_closed).toMatchObject({ reason: 'La cooperativa no tendrá capital este año' });
    view = await s.get(`/loans/${id}`);
    expect(view.delivery).toEqual({ approved: '8000.00', delivered: '4000.00', pending: '0.00' });
    const after = await s.post(`/loans/${id}/draws`, { account_id: s.cuenta.id, amount: '100.00' });
    expect([after.status, after.body.code]).toEqual([409, 'DRAWS_CLOSED']);
    const twice = await s.post(`/loans/${id}/draws/close`, { reason: 'La cooperativa no tendrá capital este año' });
    expect(twice.status).toBe(409);
    expect((await s.get('/funds')).pending_deliveries.find((p: Any) => p.loan_id === id)).toBeUndefined();

    if (s.h.owner) {
      const [r] = await s.h.owner.query<Any>('SELECT count(*)::int AS n FROM coopasaportes.loan_draw_reversal r JOIN coopasaportes.loan_draw d ON d.id = r.draw_id WHERE d.loan_id = $1', [id]);
      expect(r!.n).toBe(1);
      const [l] = await s.h.owner.query<Any>('SELECT draws_closed_reason FROM coopasaportes.loan WHERE id = $1', [id]);
      expect(l!.draws_closed_reason).toBe('La cooperativa no tendrá capital este año');
    }
  });

  it('solo método coopasaportes, con más de un mes y antes del último mes del plazo; un préstamo entregado completo no recibe entregas', async () => {
    const s = await setup();
    const single = await s.approved('draw-loan-0003', '2000.00', 1);
    const one = await s.post(`/loans/${single}/disburse`, { account_id: s.cuenta.id, amount: '1000.00' });
    expect([one.status, one.body.code]).toEqual([422, 'PARTIAL_NEEDS_TERM']);

    const full = await s.approved('draw-loan-0004', '2000.00', 3);
    expect((await s.post(`/loans/${full}/disburse`, { account_id: s.cuenta.id })).status).toBe(200);
    const notPartial = await s.post(`/loans/${full}/draws`, { account_id: s.cuenta.id, amount: '100.00' });
    expect([notPartial.status, notPartial.body.code]).toEqual([422, 'NOT_PARTIAL']);
    expect((await s.get(`/loans/${full}`)).delivery).toBeUndefined();

    // 3 meses: vencen 16-nov, 16-dic y 16-ene; después del 16-dic ya no queda un mes completo.
    const short = await s.approved('draw-loan-0005', '2000.00', 3);
    expect((await s.post(`/loans/${short}/disburse`, { account_id: s.cuenta.id, amount: '1000.00' })).status).toBe(200);
    await s.setDay('2026-12-17');
    const late = await s.post(`/loans/${short}/draws`, { account_id: s.cuenta.id, amount: '500.00' });
    expect([late.status, late.body.code]).toEqual([422, 'DRAW_TOO_LATE']);
  });
});
