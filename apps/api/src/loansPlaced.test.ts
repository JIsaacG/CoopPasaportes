import Decimal from 'decimal.js';
import { describe, expect, it } from 'vitest';
import { makeHarness } from './testkit.js';

type Any = Record<string, any>;
const sum = (xs: string[]): string => xs.reduce((a, b) => a.plus(b), new Decimal(0)).toFixed(2);
const TODAY = '2026-10-16';

/** Producto con método coopasaportes (área General) para cargar préstamos históricos. */
const PRODUCT = {
  product_code: 'NORMAL', name: 'Préstamo coopasaportes (prueba)', annual_nominal_rate: '0.24', minimum_principal: '500.00', maximum_principal: '50000.00',
  minimum_installments: 1, maximum_installments: 24, repayment_frequency: 'MONTHLY', amortization_method: 'LEVEL_PAYMENT', interest_basis: 'MENSUAL_SALDO',
  late_interest: { enabled: false, annual_nominal_rate: null, grace_days: null, allow_concurrent_ordinary_interest: false },
  fees: [], max_active_loans_per_member: null, guarantee_pct_of_contributions: null, approval_reference: 'Prueba', currency: 'HNL'};

describe('reporte de préstamos colocados', () => {
  it('lista cada préstamo desembolsado con fecha, deudor, número, plazo y monto, y el total de cada mes, solo del área pedida', async () => {
    const h = await makeHarness();
    const t = await h.login();
    const get = async (url: string) => h.call(t, 'GET', url);
    const post = async (url: string, body: unknown = {}) => h.call(t, 'POST', url, body);
    let p = (await post('/products', PRODUCT)).body.data;
    p = (await post(`/products/${p.id}/approve`)).body.data;
    p = (await post(`/products/${p.id}/activate`, { effective_from: TODAY })).body.data;
    const members = (await get('/members')).body.data as Any[];
    const cuenta = ((await get('/accounts')).body.data as Any[]).find((a) => a.code === 'NORMAL')!;
    const a = members.find((x) => x.code === 'AF-0003')!;
    const b = members.find((x) => x.code === 'AF-0007')!;

    const before = (await get('/reports/loans-placed?area=general&year=2026')).body.data as Any;
    const load = async (m: Any, principal: string, n: number, date: string, key: string) => {
      const r = await post('/loans/historical', { product_id: p.id, member_id: m.id, principal, installments: n, disbursement_date: date, account_id: cuenta.id, purpose: 'Prueba', idempotency_key: key });
      expect(r.status, JSON.stringify(r.body)).toBe(200);
      return r.body.data as Any;
    };
    const l1 = await load(a, '15000.00', 9, '2026-02-05', 'placed-0001');
    const l2 = await load(b, '3000.00', 4, '2026-02-10', 'placed-0002');
    const l3 = await load(a, '5000.00', 7, '2026-04-12', 'placed-0003');

    const r = await get('/reports/loans-placed?area=general&year=2026');
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    const rep = r.body.data as Any;
    expect(rep.months.map((x: Any) => x.month)).toEqual(Array.from({ length: 12 }, (_, i) => `2026-${String(i + 1).padStart(2, '0')}`));
    expect(rep.rows.find((x: Any) => x.id === l1.id)).toMatchObject({ date: '2026-02-05', month: '2026-02', member_code: 'AF-0003', number: l1.number, installments: 9, amount: '15000.00', refinanced: '0.00' });
    expect(rep.rows.find((x: Any) => x.id === l3.id)).toMatchObject({ month: '2026-04', amount: '5000.00' });
    expect(rep.rows.every((x: Any) => x.member_name)).toBe(true);
    expect([...rep.rows].map((x: Any) => x.date)).toEqual([...rep.rows].map((x: Any) => x.date).sort());
    // Los totales cuadran: filas = meses = total del año; febrero subió exactamente lo colocado.
    expect(sum(rep.rows.map((x: Any) => x.amount))).toBe(rep.totals.amount);
    expect(sum(rep.months.map((x: Any) => x.total))).toBe(rep.totals.amount);
    expect(sum([rep.months[1].total, '-18000.00'])).toBe(before.months[1].total);
    expect(rep.months[1].count - before.months[1].count).toBe(2);

    // Un tramo de meses solo trae esos meses; el área aportaciones no trae préstamos del área General.
    const tramo = (await get('/reports/loans-placed?area=general&year=2026&from=4&to=4')).body.data as Any;
    expect(tramo.months.map((x: Any) => x.month)).toEqual(['2026-04']);
    expect(tramo.rows.some((x: Any) => x.id === l3.id)).toBe(true);
    expect(tramo.rows.some((x: Any) => x.id === l2.id)).toBe(false);
    const nav = (await get('/reports/loans-placed?area=aportaciones&year=2026')).body.data as Any;
    expect(nav.rows.some((x: Any) => [l1.id, l2.id, l3.id].includes(x.id))).toBe(false);
    expect((await get('/reports/loans-placed?area=general&year=2026&from=5&to=2')).body.code).toBe('INVALID_MONTH_RANGE');
    expect((await get('/reports/loans-placed?year=2026')).status).toBe(400);
    expect((await get('/reports/loans-placed?area=otro&year=2026')).status).toBe(400);
  });

  it('una cuenta que opera solo el aportaciones no ve los préstamos colocados del área General', async () => {
    const h = await makeHarness();
    const t = await h.login();
    const PASS = 'Temporal2026x';
    const u = await h.call(t, 'POST', '/users', { username: 'solo.aportaciones', display_name: 'aportaciones', role: 'OPERADOR', product_scope: [], password: PASS });
    expect(u.status, JSON.stringify(u.body)).toBe(200);
    let tok = await h.login('solo.aportaciones', PASS);
    const ch = await h.call(tok, 'POST', '/auth/change-password', { current_password: PASS, new_password: 'Definitiva2026y' });
    tok = (ch.body.data?.token as string | undefined) ?? tok;
    expect((await h.call(tok, 'GET', '/reports/loans-placed?area=general&year=2026')).status).toBe(403);
    expect((await h.call(tok, 'GET', '/reports/loans-placed?area=aportaciones&year=2026')).status).toBe(200);
  });
});
