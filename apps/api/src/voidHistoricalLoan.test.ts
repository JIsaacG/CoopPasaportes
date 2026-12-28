import { describe, expect, it } from 'vitest';
import { DEMO_PROOF } from './seed/seed.js';
import { makeHarness } from './testkit.js';

type Any = Record<string, any>;
const TODAY = '2026-10-16';

/** Préstamo aportaciones con método coopasaportes al 2 % mensual sobre saldo. */
const PRODUCT = {
  product_code: 'NORMAL', name: 'Préstamo aportaciones 2 % (prueba)', annual_nominal_rate: '0.24', minimum_principal: '500.00', maximum_principal: '50000.00',
  minimum_installments: 1, maximum_installments: 12, repayment_frequency: 'MONTHLY', amortization_method: 'LEVEL_PAYMENT', interest_basis: 'MENSUAL_SALDO',
  late_interest: { enabled: false, annual_nominal_rate: null, grace_days: null, allow_concurrent_ordinary_interest: false },
  fees: [], max_active_loans_per_member: null, guarantee_pct_of_contributions: null, approval_reference: 'Prueba', currency: 'HNL'};

describe('préstamo histórico cargado con una fecha equivocada', () => {
  it('se anulan sus recibos y el préstamo, el dinero vuelve a la cuenta, y se carga bien con los pagos en la cuota que indicó la cooperativa', async () => {
    const h = await makeHarness();
    const t = await h.login();
    const get = async (url: string) => h.call(t, 'GET', url);
    const post = async (url: string, body: unknown = {}, tok = t) => h.call(tok, 'POST', url, body);
    let p = (await post('/products', PRODUCT)).body.data;
    p = (await post(`/products/${p.id}/approve`)).body.data;
    p = (await post(`/products/${p.id}/activate`, { effective_from: TODAY })).body.data;
    const members = (await get('/members')).body.data as Any[];
    const m = members.find((x) => x.code === 'AF-0008')!;
    const account = async () => ((await get('/accounts')).body.data as Any[]).find((a) => a.code === 'NORMAL')!;
    const cuenta = await account();
    let n = 0;
    const pay = async (loanId: string, date: string, amount: string, period?: number, tok = t) => post('/receipts', {
      member_id: m.id, business_date: date, account_id: cuenta.id, method: 'DEPOSITO', proof_data_url: DEMO_PROOF,
      lines: [{ type: 'LOAN', loan_id: loanId, amount, ...(period ? { period } : {}) }], idempotency_key: `anular-${++n}-0000`}, tok);
    // Fondos en la cuenta del aportaciones.
    expect((await post('/receipts', { member_id: m.id, business_date: '2026-03-10', account_id: cuenta.id, method: 'DEPOSITO', proof_data_url: DEMO_PROOF, lines: [{ type: 'CONTRIBUTION', amount: '5000.00' }], idempotency_key: 'anular-fondos-0000' })).status).toBe(200);
    const start = (await account()).balance;
    // Sobre PostgreSQL: diferencia entre la cartera según los préstamos y según la contabilidad (no debe cambiar al anular).
    const gap = async () => {
      if (!h.owner) return null;
      const [r] = await h.owner.query<Any>("SELECT (segun_registros - segun_contabilidad)::text AS d FROM coopasaportes.reconciliation WHERE cuenta = 'CARTERA_CREDITOS'");
      return r?.d ?? null;
    };
    const gapBefore = await gap();

    // Cargado por error con fecha 04-abr (debía ser 04-jul): el sistema cobra meses que no corresponden.
    const wrong = (await post('/loans/historical', { product_id: p.id, member_id: m.id, principal: '1500.00', installments: 3, disbursement_date: '2026-04-04', account_id: cuenta.id, purpose: 'Prueba', idempotency_key: 'anular-loan-01' })).body.data as Any;
    const r1 = await pay(wrong.id, '2026-08-22', '525.00');
    const r2 = await pay(wrong.id, '2026-09-28', '550.00');
    expect([r1.status, r2.status]).toEqual([200, 200]);

    // Con recibos vigentes no se anula; solo gerencia anula; el motivo es obligatorio.
    const voidIt = (tok = t, reason = 'Fecha de entrega equivocada: fue el 04-jul') => post(`/loans/${wrong.id}/void`, { reason }, tok);
    const res = await voidIt();
    expect(res.status, JSON.stringify(res.body)).toBe(409);
    expect(res.body.message).toContain(r2.body.data.folio);
    expect((await voidIt(t, 'corto')).status).toBe(400);
    // Los recibos se anulan del último al primero.
    expect((await post(`/receipts/${r1.body.data.id}/reverse`, { reason: 'Préstamo cargado con fecha equivocada' })).status).toBe(409);
    expect((await post(`/receipts/${r2.body.data.id}/reverse`, { reason: 'Préstamo cargado con fecha equivocada' })).status).toBe(200);
    expect((await post(`/receipts/${r1.body.data.id}/reverse`, { reason: 'Préstamo cargado con fecha equivocada' })).status).toBe(200);

    const PASS = 'Temporal2026x';
    expect((await post('/users', { username: 'caja.navidad', display_name: 'Caja', role: 'OPERADOR', product_scope: [], password: PASS })).status).toBe(200);
    let op = await h.login('caja.navidad', PASS);
    op = ((await h.call(op, 'POST', '/auth/change-password', { current_password: PASS, new_password: 'Definitiva2026y' })).body.data?.token as string | undefined) ?? op;
    expect((await voidIt(op)).status).toBe(403);

    const v = await voidIt();
    expect(v.status, JSON.stringify(v.body)).toBe(200);
    expect(v.body.data).toMatchObject({ status: 'ANULADO', closed_reason: 'Anulado: Fecha de entrega equivocada: fue el 04-jul' });
    expect((await account()).balance).toBe(start);
    expect(await gap()).toBe(gapBefore);
    expect((await voidIt()).status).toBe(409);
    expect((await pay(wrong.id, '2026-10-01', '100.00')).status).toBe(422);

    // Carga correcta: entregado el 04-jul; la cooperativa aplicó el pago del 22-ago a la cuota 1 y el del 28-sep a la 2.
    const lr = await post('/loans/historical', { product_id: p.id, member_id: m.id, principal: '1500.00', installments: 3, disbursement_date: '2026-07-04', account_id: cuenta.id, purpose: 'Prueba', idempotency_key: 'anular-loan-02' });
    expect(lr.status, JSON.stringify(lr.body)).toBe(200);
    const good = lr.body.data as Any;
    expect((await pay(good.id, '2026-08-22', '525.00', 1, op)).status).toBe(403);
    expect((await pay(good.id, '2026-08-22', '525.00', 4)).status).toBe(422);
    const ok1 = await pay(good.id, '2026-08-22', '525.00', 1);
    expect(ok1.status, JSON.stringify(ok1.body)).toBe(200);
    expect((await pay(good.id, '2026-09-28', '550.00', 2)).status).toBe(200);
    const ledger = (await get(`/loans/${good.id}`)).body.data.ledger as Any[];
    expect(ledger.map((x) => [x.n, x.interest, x.paid, x.closing])).toEqual([[1, '30.00', '525.00', '1005.00'], [2, '20.10', '550.00', '475.10'], [3, '9.50', '0.00', '484.60']]);
    expect(ok1.body.data.allocations.map((x: Any) => x.period)).toEqual([1, 1]);
    expect((await account()).balance).toBe((Number(start) - 1500 + 525 + 550).toFixed(2));

    // El reparto del aportaciones no cuenta el préstamo anulado.
    const rep = (await get('/reports/aportaciones-distribution?year=2026')).body.data as Any;
    expect(rep.loans.map((l: Any) => l.number)).toContain(good.number);
    expect(rep.loans.map((l: Any) => l.number)).not.toContain(wrong.number);
  });

  it('los pagos de un préstamo histórico se vuelven a aplicar a las cuotas de la tabla de la cooperativa, y su excedente queda anotado', async () => {
    const h = await makeHarness();
    const t = await h.login();
    const get = async (url: string) => h.call(t, 'GET', url);
    const post = async (url: string, body: unknown = {}, tok = t) => h.call(tok, 'POST', url, body);
    let p = (await post('/products', PRODUCT)).body.data;
    p = (await post(`/products/${p.id}/approve`)).body.data;
    p = (await post(`/products/${p.id}/activate`, { effective_from: TODAY })).body.data;
    const m = ((await get('/members')).body.data as Any[]).find((x) => x.code === 'AF-0007')!;
    const account = async () => ((await get('/accounts')).body.data as Any[]).find((a) => a.code === 'NORMAL')!;
    const cuenta = await account();
    let n = 0;
    const pay = async (loanId: string, date: string, amount: string, period?: number) => post('/receipts', {
      member_id: m.id, business_date: date, account_id: cuenta.id, method: 'DEPOSITO', proof_data_url: DEMO_PROOF,
      lines: [{ type: 'LOAN', loan_id: loanId, amount, ...(period ? { period } : {}) }], idempotency_key: `reasignar-${++n}-0000`});
    expect((await post('/receipts', { member_id: m.id, business_date: '2026-03-10', account_id: cuenta.id, method: 'DEPOSITO', proof_data_url: DEMO_PROOF, lines: [{ type: 'CONTRIBUTION', amount: '5000.00' }], idempotency_key: 'reasignar-fondos-0000' })).status).toBe(200);
    const gap = async () => {
      if (!h.owner) return null;
      const [r] = await h.owner.query<Any>("SELECT (segun_registros - segun_contabilidad)::text AS d FROM coopasaportes.reconciliation WHERE cuenta = 'CARTERA_CREDITOS'");
      return r?.d ?? null;
    };

    // L 3,000 a 3 cuotas (vencen 13-may, 13-jun, 13-jul). Pagos tardíos sin indicar la cuota: van al mes en curso (la 2 y la 3).
    const loan = (await post('/loans/historical', { product_id: p.id, member_id: m.id, principal: '3000.00', installments: 3, disbursement_date: '2026-04-13', account_id: cuenta.id, purpose: 'Prueba', idempotency_key: 'reasignar-loan-1' })).body.data as Any;
    const gapBefore = await gap();
    const r1 = (await pay(loan.id, '2026-05-30', '1100.00')).body.data;
    const r2 = (await pay(loan.id, '2026-06-30', '1100.00')).body.data;
    expect([r1.allocations[0].period, r2.allocations[0].period]).toEqual([2, 3]);
    const before = (await account()).balance;

    // Se anulan (del último al primero) y se registran de nuevo en las cuotas 1 y 2, como la tabla de la cooperativa.
    for (const r of [r2, r1]) { const rv = await post(`/receipts/${r.id}/reverse`, { reason: "Reasignar a la cuota de la tabla de la cooperativa" }); expect(rv.status, JSON.stringify(rv.body)).toBe(200); }
    expect((await get(`/loans/${loan.id}`)).body.data.ledger.filter((x: Any) => x.payments.length > 0)).toEqual([]);
    expect(await gap()).toBe(gapBefore);
    expect((await pay(loan.id, '2026-05-30', '1100.00', 1)).status).toBe(200);
    expect((await pay(loan.id, '2026-06-30', '1100.00', 2)).status).toBe(200);
    const ledger = (await get(`/loans/${loan.id}`)).body.data.ledger as Any[];
    // 3,000 + 60 − 1,100 = 1,960 → + 39.20 − 1,100 = 899.20 (interés del 2 % sobre el saldo de cada mes).
    expect(ledger.slice(0, 2).map((x) => [x.n, x.interest, x.paid, x.closing])).toEqual([[1, '60.00', '1100.00', '1960.00'], [2, '39.20', '1100.00', '899.20']]);
    expect((await account()).balance).toBe(before);
    // La cartera según los préstamos y según la contabilidad siguen cuadrando igual que antes de los pagos.
    expect(await gap()).toBe(gapBefore);

    // Excedente: solo gerencia, solo préstamos anteriores al sistema, no se repite y queda en el préstamo.
    const PASS = 'Temporal2026x';
    expect((await post('/users', { username: 'caja.navidad2', display_name: 'Caja', role: 'OPERADOR', product_scope: [], password: PASS })).status).toBe(200);
    let op = await h.login('caja.navidad2', PASS);
    op = ((await h.call(op, 'POST', '/auth/change-password', { current_password: PASS, new_password: 'Definitiva2026y' })).body.data?.token as string | undefined) ?? op;
    const surplus = { date: '2026-06-30', amount: '29.80', note: 'Pagó de más según la tabla de la cooperativa' };
    expect((await post(`/loans/${loan.id}/surplus`, surplus, op)).status).toBe(403);
    expect((await post(`/loans/${loan.id}/surplus`, { ...surplus, note: 'corto' })).status).toBe(400);
    expect((await post(`/loans/${loan.id}/surplus`, { ...surplus, date: '2026-01-01' })).status).toBe(422);
    const s = await post(`/loans/${loan.id}/surplus`, surplus);
    expect(s.status, JSON.stringify(s.body)).toBe(200);
    expect((await post(`/loans/${loan.id}/surplus`, surplus)).status).toBe(409);
    expect((await get(`/loans/${loan.id}`)).body.data.import_meta.surpluses).toMatchObject([{ date: '2026-06-30', amount: '29.80', note: surplus.note }]);
  });
});
