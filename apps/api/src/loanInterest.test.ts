import Decimal from 'decimal.js';
import { describe, expect, it } from 'vitest';
import { DEMO_PROOF } from './seed/seed.js';
import { makeHarness } from './testkit.js';

type Any = Record<string, any>;
const sum = (xs: string[]): string => xs.reduce((a, b) => a.plus(b), new Decimal(0)).toFixed(2);
const TODAY = '2026-10-16';

/** Producto con método coopasaportes al 2 % mensual (área General: reestructura por mora). */
const PRODUCT = {
  product_code: name: 'Préstamo coopasaportes 2 % (prueba)', annual_nominal_rate: '0.24', minimum_principal: '500.00', maximum_principal: '50000.00',
  minimum_installments: 1, maximum_installments: 24, repayment_frequency: 'MONTHLY', amortization_method: 'LEVEL_PAYMENT', interest_basis: 'MENSUAL_SALDO',
  late_interest: { enabled: false, annual_nominal_rate: null, grace_days: null, allow_concurrent_ordinary_interest: false },
  fees: [], max_active_loans_per_member: null, guarantee_pct_of_contributions: null, approval_reference: 'Prueba', currency: 'HNL'};

/** Las cifras del reporte cuadran: por préstamo, interés = pagado + falta − prestado; los totales suman las filas. */
function expectConsistent(r: Any) {
  for (const l of r.loans) expect(sum([l.paid, l.due, `-${l.principal}`])).toBe(l.interest);
  for (const k of ['principal', 'paid', 'due', 'interest']) expect(sum(r.loans.map((l: Any) => l[k]))).toBe(r.totals[k]);
  expect(r.totals.loans).toBe(r.loans.length);
  expect(r.totals.active_loans).toBe(r.loans.filter((l: Any) => l.status === 'DESEMBOLSADO').length);
  expect(r.totals.members).toBe(new Set(r.loans.map((l: Any) => l.member_id)).size);
}

describe('reporte de intereses generados por persona', () => {
  it('sirve para cada área: interés de cada préstamo del año = lo pagado + lo que falta para cancelar − lo prestado, y cambia con cada pago', async () => {
    const h = await makeHarness();
    const t = await h.login();
    const get = async (url: string) => h.call(t, 'GET', url);
    const post = async (url: string, body: unknown = {}) => h.call(t, 'POST', url, body);
    let p = (await post('/products', PRODUCT)).body.data;
    p = (await post(`/products/${p.id}/approve`)).body.data;
    p = (await post(`/products/${p.id}/activate`, { effective_from: TODAY })).body.data;
    expect(p.status, JSON.stringify(p)).toBe('ACTIVE');
    const members = (await get('/members')).body.data as Any[];
    const cuenta = ((await get('/accounts')).body.data as Any[]).find((a) => a.code === 'NORMAL')!;
    const c = members.find((x) => x.code === 'AF-0008')!;
    const report = async (area: string) => { const r = await get(`/reports/loan-interest?area=${area}&year=2026`); expect(r.status, JSON.stringify(r.body)).toBe(200); return r.body.data as Any; };

    // Préstamo de L 1,000 a 2 cuotas (cuota 515.05) y su primera cuota.
    const lr = await post('/loans/historical', { product_id: p.id, member_id: c.id, principal: '1000.00', installments: 2, disbursement_date: '2026-08-16', account_id: cuenta.id, purpose: 'Prueba', idempotency_key: 'interes-loan-01' });
    expect(lr.status, JSON.stringify(lr.body)).toBe(200);
    const loan = lr.body.data as Any;
    let n = 0;
    const pay = async (date: string, amount: string) => {
      const r = await post('/receipts', { member_id: c.id, business_date: date, account_id: cuenta.id, method: 'DEPOSITO', proof_data_url: DEMO_PROOF, lines: [{ type: 'LOAN', loan_id: loan.id, amount }], idempotency_key: `interes-${++n}-0000` });
      expect(r.status, JSON.stringify(r.body)).toBe(200);
    };
    await pay('2026-09-16', '515.05');

    const g1 = await report('general');
    expectConsistent(g1);
    expect(g1).toMatchObject({ area: 'general', year: 2026, as_of: TODAY });
    expect(g1.years).toContain(2026);
    expect(g1.loans.find((l: Any) => l.id === loan.id)).toMatchObject({
      number: loan.number, product_code: member_code: 'AF-0008', status: 'DESEMBOLSADO', disbursement_date: '2026-08-16',
      principal: '1000.00', paid: '515.05', due: '515.05', interest: '30.10'});
    expect(g1.loans.every((l: Any) => l.member_name && !('account_id' in l))).toBe(true);
    // Cada área trae solo sus productos; el aportaciones da las mismas cifras que el reparto.
    const nav = await report();
    expectConsistent(nav);
    expect(nav.loans.some((l: Any) => l.id === loan.id)).toBe(false);
    expect((await report('spin-off')).loans.some((l: Any) => l.id === loan.id)).toBe(false);
    const dist = (await get('/reports/aportaciones-distribution?year=2026')).body.data as Any;
    expect(nav.loans).toEqual(dist.loans);
    expect(nav.totals.interest).toBe(dist.totals.interest);
    // Otro año no trae el préstamo.
    expect((await get('/reports/loan-interest?area=general&year=2025')).body.data.loans.some((l: Any) => l.id === loan.id)).toBe(false);

    // Con el último pago el préstamo queda cancelado: ya no falta nada y el interés no cambia.
    await pay(TODAY, '515.05');
    const g2 = await report('general');
    expectConsistent(g2);
    expect(g2.loans.find((l: Any) => l.id === loan.id)).toMatchObject({ status: 'CANCELADO_POR_PAGO', paid: '1030.10', due: '0.00', interest: '30.10' });

    expect((await get('/reports/loan-interest?year=2026')).status).toBe(400);
    expect((await get('/reports/loan-interest?area=otro&year=2026')).status).toBe(400);
    expect((await get('/reports/loan-interest?area=general&year=1990')).status).toBe(400);
  });

  it('una cuenta que opera solo el aportaciones no ve los intereses del área General', async () => {
    const h = await makeHarness();
    const t = await h.login();
    const PASS = 'Temporal2026x';
    const u = await h.call(t, 'POST', '/users', { username: 'solo.aportaciones', display_name: 'aportaciones', role: 'OPERADOR', product_scope: [], password: PASS });
    expect(u.status, JSON.stringify(u.body)).toBe(200);
    let tok = await h.login('solo.aportaciones', PASS);
    const ch = await h.call(tok, 'POST', '/auth/change-password', { current_password: PASS, new_password: 'Definitiva2026y' });
    tok = (ch.body.data?.token as string | undefined) ?? tok;
    expect((await h.call(tok, 'GET', '/reports/loan-interest?area=general&year=2026')).status).toBe(403);
    expect((await h.call(tok, 'GET', '/reports/loan-interest?area=spin-off&year=2026')).status).toBe(403);
    expect((await h.call(tok, 'GET', '/reports/loan-interest?area=aportaciones&year=2026')).status).toBe(200);
  });
});
