import { describe, expect, it } from 'vitest';
import { DEMO_PROOF } from './seed/seed.js';
import { makeHarness } from './testkit.js';

type Any = Record<string, any>;
const TODAY = '2026-10-16';
const PRODUCT = {
  product_code: 'NORMAL', name: 'Préstamo aportaciones 2 % (prueba)', annual_nominal_rate: '0.02', minimum_principal: '500.00', maximum_principal: '50000.00',
  minimum_installments: 1, maximum_installments: 12, repayment_frequency: 'MONTHLY', amortization_method: 'LEVEL_PAYMENT', interest_basis: 'MENSUAL_SALDO',
  late_interest: { enabled: false, annual_nominal_rate: null, grace_days: null, allow_concurrent_ordinary_interest: false },
  fees: [], max_active_loans_per_member: null, guarantee_pct_of_contributions: null, approval_reference: 'Prueba', currency: 'HNL'};

describe('recibo de cobro: efectivo sin foto, verlo y reimprimirlo', () => {
  it('en efectivo el recibo del sistema es el comprobante; cada impresión queda en la bitácora (original y reimpresiones)', async () => {
    const h = await makeHarness();
    const t = await h.login();
    const get = async (url: string, tok = t) => h.call(tok, 'GET', url);
    const post = async (url: string, body: unknown = {}, tok = t) => h.call(tok, 'POST', url, body);
    let p = (await post('/products', PRODUCT)).body.data;
    p = (await post(`/products/${p.id}/approve`)).body.data;
    p = (await post(`/products/${p.id}/activate`, { effective_from: TODAY })).body.data;
    const m = ((await get('/members')).body.data as Any[]).find((x) => x.code === 'AF-0008')!;
    const cuenta = ((await get('/accounts')).body.data as Any[]).find((a) => a.code === 'NORMAL')!;
    expect((await post('/receipts', { member_id: m.id, business_date: '2026-03-10', account_id: cuenta.id, method: 'DEPOSITO', proof_data_url: DEMO_PROOF, lines: [{ type: 'CONTRIBUTION', amount: '5000.00' }], idempotency_key: 'doc-fondos-0000' })).status).toBe(200);
    const loan = (await post('/loans/historical', { product_id: p.id, member_id: m.id, principal: '1000.00', installments: 2, disbursement_date: '2026-08-16', account_id: cuenta.id, purpose: 'Prueba', idempotency_key: 'doc-loan-0001' })).body.data as Any;

    // Caja: en efectivo cobra sin foto; un depósito sin foto se rechaza.
    const PASS = 'Temporal2026x';
    expect((await post('/users', { username: 'caja.doc', display_name: 'Cajera de prueba', role: 'OPERADOR', product_scope: [], password: PASS })).status).toBe(200);
    let op = await h.login('caja.doc', PASS);
    op = ((await h.call(op, 'POST', '/auth/change-password', { current_password: PASS, new_password: 'Definitiva2026y' })).body.data?.token as string | undefined) ?? op;
    const pay = (date: string, method: string, key: string) => post('/receipts', { member_id: m.id, business_date: date, account_id: cuenta.id, method, lines: [{ type: 'LOAN', loan_id: loan.id, amount: '515.05' }], idempotency_key: key }, op);
    const noProof = await pay('2026-09-16', 'DEPOSITO', 'doc-dep-00001');
    expect(noProof.status).toBe(422);
    expect(noProof.body.code).toBe('PROOF_REQUIRED');
    const r1 = await pay('2026-09-16', 'EFECTIVO', 'doc-cash-0001');
    expect(r1.status, JSON.stringify(r1.body)).toBe(200);
    expect(r1.body.data.proof).toBeUndefined();
    expect(r1.body.data.proof_pending).toBeUndefined();
    const r2 = await pay(TODAY, 'EFECTIVO', 'doc-cash-0002');
    expect(r2.status, JSON.stringify(r2.body)).toBe(200);
    // Un cobro en efectivo sin foto no queda como «pendiente de subsanar».
    expect(((await get('/receipts?proof_pending=1')).body.data as Any[]).map((x) => x.folio)).not.toContain(r1.body.data.folio);

    // El documento: persona, cuenta, quién cobró y las cuotas con pago hasta ese recibo (no las de después).
    const d1 = (await get(`/receipts/${r1.body.data.id}/document`)).body.data as Any;
    expect(d1).toMatchObject({ member: { code: 'AF-0008' }, account: { code: 'NORMAL' }, cashier: 'Cajera de prueba', prints: [] });
    expect(d1.rows).toMatchObject([{ kind: 'LOAN', amount: '515.05', loan: { number: loan.number, period: 1, cuotas: { paid: 1, total: 2, settled: false } } }]);
    const d2 = (await get(`/receipts/${r2.body.data.id}/document`)).body.data as Any;
    expect(d2.rows[0].loan.cuotas).toEqual({ paid: 2, total: 2, settled: true });

    // Imprimir: la primera es el original, las siguientes reimpresiones; quedan en la bitácora con quién y cuándo.
    const pr1 = await post(`/receipts/${r1.body.data.id}/print`, {}, op);
    expect(pr1.status, JSON.stringify(pr1.body)).toBe(200);
    expect(pr1.body.data).toMatchObject({ copy: 1, by: 'caja.doc' });
    expect((await post(`/receipts/${r1.body.data.id}/print`)).body.data.copy).toBe(2);
    const again = (await get(`/receipts/${r1.body.data.id}/document`)).body.data as Any;
    expect(again.prints.map((x: Any) => x.copy)).toEqual([1, 2]);
    expect(again.prints[0].by).toBe('caja.doc');
    expect((await get(`/receipts/${r2.body.data.id}/document`)).body.data.prints).toEqual([]);

    // La carga histórica (cargarRecibo.ts, claves `carga-…`) muestra su respaldo de Hostinger; los cobros nuevos, el recibo del sistema.
    expect(d1.historical).toBe(false);
    const hist = await post('/receipts', { member_id: m.id, business_date: '2026-04-11', account_id: cuenta.id, method: 'DEPOSITO', external_ref: 'HIST-1', proof_data_url: DEMO_PROOF, lines: [{ type: 'CONTRIBUTION', amount: '100.00' }], idempotency_key: 'carga-0123456789abcdef' });
    expect(hist.status, JSON.stringify(hist.body)).toBe(200);
    // Lo registró gerencia; la cajera y quien solo consulta también lo ven como histórico (la marca no depende de quién mira).
    expect((await get(`/receipts/${hist.body.data.id}/document`)).body.data.historical).toBe(true);
    expect((await get(`/receipts/${hist.body.data.id}/document`, op)).body.data.historical).toBe(true);
    expect((await get(`/receipts/${r1.body.data.id}/document`, op)).body.data.historical).toBe(false);

    // Quien solo consulta no imprime (no registra) ni ve un recibo que no existe.
    expect((await post('/users', { username: 'consulta.doc', display_name: 'Consulta', role: 'CONSULTA', password: PASS })).status).toBe(200);
    let ro = await h.login('consulta.doc', PASS);
    ro = ((await h.call(ro, 'POST', '/auth/change-password', { current_password: PASS, new_password: 'Definitiva2026y' })).body.data?.token as string | undefined) ?? ro;
    expect((await post(`/receipts/${r1.body.data.id}/print`, {}, ro)).status).toBe(403);
    expect((await get('/receipts/00000000-0000-4000-8000-000000000000/document')).status).toBe(404);
    expect((await get(`/receipts/${hist.body.data.id}/document`, ro)).body.data.historical).toBe(true);
  });
});
