import { describe, expect, it } from 'vitest';
import { DEMO_PROOF } from './seed/seed.js';
import { makeHarness } from './testkit.js';

type Any = Record<string, any>;
const TODAY = '2026-10-16';

/** Producto con el método coopasaportes (1.25 % mensual sobre saldo). */
const COOP_PRODUCT = {
  product_code: 'NORMAL', name: 'Préstamo coopasaportes (prueba)', annual_nominal_rate: '0.0125', minimum_principal: '1000.00', maximum_principal: '300000.00',
  minimum_installments: 1, maximum_installments: 84, repayment_frequency: 'MONTHLY', amortization_method: 'LEVEL_PAYMENT', interest_basis: 'MENSUAL_SALDO',
  late_interest: { enabled: false, annual_nominal_rate: null, grace_days: null, allow_concurrent_ordinary_interest: false },
  fees: [], max_active_loans_per_member: null, guarantee_pct_of_contributions: null, approval_reference: 'Acta No. 5', currency: 'HNL'};

async function setup() {
  const h = await makeHarness();
  const t = await h.login();
  const get = async (url: string) => (await h.call(t, 'GET', url)).body.data;
  const post = async (url: string, body: unknown = {}) => h.call(t, 'POST', url, body);
  // Las solicitudes las registra caja: quien solicita no puede aprobar.
  const op = await h.login('operador.demo', 'Operador2026#demo');
  const request = async (body: unknown) => h.call(op, 'POST', '/loans', body);
  let p = (await post('/products', COOP_PRODUCT)).body.data;
  p = (await post(`/products/${p.id}/approve`)).body.data;
  p = (await post(`/products/${p.id}/activate`, { effective_from: TODAY })).body.data;
  const members = (await get('/members')) as Any[];
  const accounts = (await get('/accounts')) as Any[];
  return { h, t, get, post, request, product: p, members, cuenta: accounts.find((a) => a.code === 'NORMAL')!, aport: accounts.find((a) => a.code === 'APORTACIONES')! };
}

async function newLoan(s: Awaited<ReturnType<typeof setup>>, memberId: string, principal: string, n: number, key: string, extra: Any = {}) {
  const req = await s.request({ product_id: s.product.id, member_id: memberId, principal, installments: n, disbursement_date: TODAY, purpose: 'Prueba', idempotency_key: key, ...extra });
  expect(req.status, JSON.stringify(req.body)).toBe(200);
  expect((await s.post(`/loans/${req.body.data.id}/approve`)).status).toBe(200);
  const d = await s.post(`/loans/${req.body.data.id}/disburse`, { account_id: s.cuenta.id });
  expect(d.status, JSON.stringify(d.body)).toBe(200);
  return d.body.data as Any;
}

describe('préstamo coopasaportes por la API', () => {
  it('tabla del pagaré, pago con interés primero, liquidación con mes completo y refinanciamiento', async () => {
    const s = await setup();
    const m = s.members.find((x) => x.code === 'AF-0003')!;
    const loan = await newLoan(s, m.id, '30000.00', 12, 'coop-loan-0001');
    expect(loan.schedule[0]).toMatchObject({ payment: '2707.75', interest: '375.00' });
    expect(loan.ledger).toEqual([]);

    const rec = await s.post('/receipts', { member_id: m.id, business_date: TODAY, account_id: s.cuenta.id, method: 'TRANSFERENCIA', proof_data_url: DEMO_PROOF, lines: [{ type: 'LOAN', loan_id: loan.id, amount: '3000.00' }], idempotency_key: 'coop-pay-0001' });
    expect(rec.status, JSON.stringify(rec.body)).toBe(200);
    expect(rec.body.data.allocations).toEqual([
      { loan_id: loan.id, component: 'INTEREST', amount: '375.00', period: 1 },
      { loan_id: loan.id, component: 'CAPITAL', amount: '2625.00', period: 1 }]);
    const view = await s.get(`/loans/${loan.id}`);
    expect(view.ledger[0]).toMatchObject({ n: 1, opening: '30000.00', interest: '375.00', paid: '3000.00', closing: '27375.00' });
    expect(view.ledger[0].payments[0].ref).toBe(rec.body.data.folio);
    expect(view.summary.outstanding).toBe('27375.00');

    const quote = await s.get(`/loans/${loan.id}/payoff?date=${TODAY}`);
    expect(quote.total).toBe('27375.00');

    const before = (await s.get('/accounts')).find((a: Any) => a.id === s.cuenta.id).balance;
    const refi = await newLoan(s, m.id, '40000.00', 24, 'coop-loan-0002', { refinance_loan_ids: [loan.id] });
    expect(refi.refinances).toEqual([{ loan_id: loan.id, number: loan.number, amount: '27375.00' }]);
    const old = await s.get(`/loans/${loan.id}`);
    expect(old.status).toBe('CANCELADO_POR_PAGO');
    expect(old.closed_reason).toContain('refinanciamiento');
    const after = (await s.get('/accounts')).find((a: Any) => a.id === s.cuenta.id).balance;
    expect((Number(before) - Number(after)).toFixed(2)).toBe('12625.00');
  });

  it('sobrante al cancelar: menos de L 1.00 queda a favor de la cooperativa; más se rechaza; anular lo devuelve', async () => {
    const s = await setup();
    const m = s.members.find((x) => x.code === 'AF-0003')!;
    const loan = await newLoan(s, m.id, '1000.00', 1, 'coop-sobrante-01');
    const quote = await s.get(`/loans/${loan.id}/payoff?date=${TODAY}`);
    expect(quote.total).toBe('1012.50');
    const pay = (amount: string, key: string) => s.post('/receipts', { member_id: m.id, business_date: TODAY, account_id: s.cuenta.id, method: 'EFECTIVO', lines: [{ type: 'LOAN', loan_id: loan.id, amount }], idempotency_key: key });

    const tooMuch = await pay('1013.50', 'coop-sobrante-pay-01');
    expect(tooMuch.status).toBe(422);
    expect(tooMuch.body.code).toBe('EXCESS_NOT_ALLOWED');

    const before = (await s.get('/accounts')).find((a: Any) => a.id === s.cuenta.id).balance;
    const rec = await pay('1012.90', 'coop-sobrante-pay-02');
    expect(rec.status, JSON.stringify(rec.body)).toBe(200);
    expect(rec.body.data.total).toBe('1012.90');
    expect(rec.body.data.allocations).toEqual([
      { loan_id: loan.id, component: 'INTEREST', amount: '12.50', period: 1 },
      { loan_id: loan.id, component: 'CAPITAL', amount: '1000.00', period: 1 },
      { loan_id: loan.id, component: 'SURPLUS', amount: '0.40' }]);
    const view = await s.get(`/loans/${loan.id}`);
    expect(view.status).toBe('CANCELADO_POR_PAGO');
    expect(view.ledger[0]).toMatchObject({ paid: '1012.50', closing: '0.00' });
    expect((await s.get('/accounts')).find((a: Any) => a.id === s.cuenta.id).balance).toBe((Number(before) + 1012.9).toFixed(2));
    const journal = (await s.get('/journal')) as Any[];
    const e = journal.find((x) => x.description.startsWith(`Recibo ${rec.body.data.folio}`))!;
    const byAcc = Object.fromEntries(e.lines.map((x: Any) => [x.account, x]));
    expect(byAcc.INGRESO_SOBRANTES_DE_PAGO.credit).toBe('0.40');
    expect(byAcc.CARTERA_CREDITOS.credit).toBe('1012.50');
    // Cuenta para la utilidad del período.
    const closing = (await s.post('/closings/preview', { start: '2026-10-01', end: TODAY, label: 'Prueba', other_income: [], expenses: [] })).body.data;
    expect(closing.income.surpluses).toBe('0.40');

    // Anular el recibo devuelve todo (también el sobrante) y reabre el préstamo.
    expect((await s.post(`/receipts/${rec.body.data.id}/reverse`, { reason: 'Prueba del sobrante' })).status).toBe(200);
    expect((await s.get(`/loans/${loan.id}`)).status).toBe('DESEMBOLSADO');
    expect((await s.get('/accounts')).find((a: Any) => a.id === s.cuenta.id).balance).toBe(before);
    const after = (await s.post('/closings/preview', { start: '2026-10-01', end: TODAY, label: 'Prueba', other_income: [], expenses: [] })).body.data;
    expect(after.income.surpluses).toBeUndefined();
  });

  it('reglas de la asamblea: un cliente que no es socio necesita socio aval y respeta los límites', async () => {
    const s = await setup();
    await s.h.call(s.t, 'PUT', '/settings', { coop_rules: { non_member_max_principal: '50000.00', guarantor_savings_pct: '0.60', member_only_from: '100000.00', payment_grace_days: 10, dividend_monthly_rate: '0.0125' } });
    const c = (await s.post('/members', { first_names: 'Cliente', last_names: 'Externo', doc_number: '0000-0000-99999', rtn: '00000000099999', address: 'Ficticia', phone: '9999-0000', email: 'cliente@example.invalid', kind: 'CLIENTE' })).body.data;
    await s.post(`/members/${c.id}/activate`);
    const base = { product_id: s.product.id, member_id: c.id, installments: 12, disbursement_date: TODAY, purpose: 'Prueba' };
    const noAval = await s.post('/loans', { ...base, principal: '5000.00', idempotency_key: 'coop-cli-0001' });
    expect(noAval.body.code).toBe('GUARANTOR_REQUIRED');
    const aval = s.members.find((x) => x.code === 'AF-0002')!;
    const ahorro = (await s.get(`/members/${aval.id}/savings`)).balances.regular;
    const tooMuch = await s.post('/loans', { ...base, principal: '5000.00', guarantor_member_id: aval.id, idempotency_key: 'coop-cli-0002' });
    expect(Number(ahorro) * 0.6).toBeLessThan(5000);
    expect(tooMuch.body.code).toBe('GUARANTOR_SAVINGS');
    const big = await s.post('/loans', { ...base, principal: '120000.00', guarantor_member_id: aval.id, idempotency_key: 'coop-cli-0003' });
    expect(big.body.code).toBe('MEMBERS_ONLY_AMOUNT');
  });
});

describe('cierre de período con dividendos, liquidación e informe anual', () => {
  it('reparte la utilidad con el método diario, la capitaliza y el informe la muestra', async () => {
    const s = await setup();
    const input = { start: '2026-08-01', end: TODAY, label: 'Período de prueba', other_income: [{ name: 'Intereses de cuentas', amount: '100.00' }], expenses: [] };
    const pre = await s.post('/closings/preview', input);
    expect(pre.status, JSON.stringify(pre.body)).toBe(200);
    const p = pre.body.data;
    expect(p.rows.length).toBeGreaterThan(5);
    expect(Number(p.distributed)).toBeLessThanOrEqual(Number(p.utility));
    expect(Number(p.distributed) + Number(p.surplus)).toBeCloseTo(Number(p.utility), 2);
    const ok = await s.post('/closings', input);
    expect(ok.status, JSON.stringify(ok.body)).toBe(200);
    const row = ok.body.data.rows.find((r: Any) => Number(r.adjusted) > 0);
    const sav = await s.get(`/members/${row.member_id}/savings`);
    expect(sav.rows.at(-1)).toMatchObject({ kind: 'DIVIDENDO', amount: row.adjusted, date: TODAY });
    const again = await s.post('/closings', input);
    expect(again.body.code).toBe('CLOSING_GAP');

    const rep = await s.get(`/reports/annual?closing_id=${ok.body.data.id}`);
    expect(rep.resultados.dividendos).toBe(ok.body.data.distributed);
    expect(rep.composicion.rows.length).toBeGreaterThan(5);
    expect((await s.get('/reports/evolution')).points).toHaveLength(1);
  });

  it('liquida a un socio que se retira: le paga su ahorro y queda retirado', async () => {
    const s = await setup();
    const m = s.members.find((x) => x.code === 'AF-0006')!;
    const before = (await s.get(`/members/${m.id}/savings`)).balances.regular;
    expect(Number(before)).toBeGreaterThan(0);
    const r = await s.post(`/members/${m.id}/liquidate`, { date: TODAY, account_id: s.aport.id, reason: 'Retiro voluntario (prueba)' });
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    expect(r.body.data.member.status).toBe('RETIRADO');
    expect(r.body.data.total).toBe(before);
    expect((await s.get(`/members/${m.id}/savings`)).balances.regular).toBe('0.00');
  });

  it('anular el pago que canceló un préstamo lo reabre y deja la tabla como antes del pago', async () => {
    const s = await setup();
    const m = s.members.find((x) => x.code === 'AF-0005')!;
    const loan = await newLoan(s, m.id, '10000.00', 6, 'coop-loan-rev1');
    const quote = await s.get(`/loans/${loan.id}/payoff?date=${TODAY}`);
    const before = (await s.get(`/loans/${loan.id}`)).summary;
    const rec = await s.post('/receipts', { member_id: m.id, business_date: TODAY, account_id: s.cuenta.id, method: 'EFECTIVO', proof_data_url: DEMO_PROOF, lines: [{ type: 'LOAN', loan_id: loan.id, amount: quote.total }], idempotency_key: 'coop-pay-rev1' });
    expect(rec.status, JSON.stringify(rec.body)).toBe(200);
    expect((await s.get(`/loans/${loan.id}`)).status).toBe('CANCELADO_POR_PAGO');

    const rev = await s.post(`/receipts/${rec.body.data.id}/reverse`, { reason: 'Pago aplicado al socio equivocado' });
    expect(rev.status, JSON.stringify(rev.body)).toBe(200);
    const view = await s.get(`/loans/${loan.id}`);
    expect(view.status).toBe('DESEMBOLSADO');
    expect(view.ledger.flatMap((l: Any) => l.payments)).toEqual([]);
    // La deuda vuelve a la de antes de pagar, y para cancelarlo se cobra lo mismo que decía la liquidación.
    expect(view.summary.outstanding).toBe(before.outstanding);
    expect(view.summary.coop.payoff).toBe(quote.total);
    // El asiento del reverso queda vinculado al del recibo, con su motivo.
    const journal = (await s.get('/journal')) as Any[];
    const mirror = journal.find((e) => e.reverses === rec.body.data.journal_entry_id);
    expect(mirror?.reversal_reason).toBe('Pago aplicado al socio equivocado');
  });
});
