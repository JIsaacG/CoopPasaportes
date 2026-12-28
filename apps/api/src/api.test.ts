import Decimal from 'decimal.js';
import { describe, expect, it } from 'vitest';
import { DEMO_PROOF } from './seed/seed.js';
import { makeHarness, type Harness } from './testkit.js';

type Any = Record<string, any>;

async function ctx() {
  const h = await makeHarness();
  const t = await h.login();
  const get = async (url: string) => (await h.call(t, 'GET', url)).body.data;
  const products = (await get('/products')) as Any[];
  const accounts = (await get('/accounts')) as Any[];
  const members = (await get('/members')) as Any[];
  const normal = products.find((p) => p.product_code === 'NORMAL' && p.status === 'ACTIVE')!;
  return { h, t, get, products, accounts, members, normal, cuentaNormal: accounts.find((a) => a.code === 'NORMAL')!, aportaciones: accounts.find((a) => a.code === 'APORTACIONES')! };
}

const post = (h: Harness, t: string, url: string, body: unknown = {}, headers?: Record<string, string>) => h.call(t, 'POST', url, body, headers);
/** Entra con la contraseña inicial y la cambia; devuelve la sesión con la que se sigue (la base cierra las anteriores). */
async function changedLogin(h: Harness, username: string, initial: string, next: string): Promise<string> {
  const tok = await h.login(username, initial);
  const r = await post(h, tok, '/auth/change-password', { current_password: initial, new_password: next });
  expect(r.status, JSON.stringify(r.body)).toBe(200);
  return (r.body.data.token as string | undefined) ?? tok;
}
/** Las solicitudes de crédito las registra caja: quien solicita no puede aprobar (servidor y base). */
const operators = new WeakMap<Harness, Promise<string>>();
const opOf = (h: Harness): Promise<string> => {
  let tok = operators.get(h);
  if (!tok) operators.set(h, (tok = h.login('operador.demo', 'Operador2026#demo')));
  return tok;
};

describe('autenticación', () => {
  it('login con la cuenta semilla admincoopasaportes', async () => {
    const h = await makeHarness();
    const r = await h.call(null, 'POST', '/auth/login', { username: 'admincoopasaportes', password: 'coopasaportes2026#' });
    expect(r.status).toBe(200);
    expect(r.body.data.user).toMatchObject({ username: 'admincoopasaportes', role: 'GERENTE' });
    expect(r.body.data.user.permissions).toContain('users.manage');
    expect(r.body.data.must_change_password).toBe(false);
    expect(JSON.stringify(r.body)).not.toContain('scrypt$');
    const me = await h.call(r.body.data.token, 'GET', '/auth/me');
    expect(me.body.data.username).toBe('admincoopasaportes');
  });

  it('rechaza credenciales y rutas sin token; bloquea tras 5 fallos', async () => {
    const h = await makeHarness();
    expect((await h.call(null, 'GET', '/members')).status).toBe(401);
    expect((await h.call('basura.token', 'GET', '/members')).status).toBe(401);
    for (let i = 0; i < 5; i++) expect((await h.call(null, 'POST', '/auth/login', { username: 'admincoopasaportes', password: 'mala' })).status).toBe(401);
    const locked = await h.call(null, 'POST', '/auth/login', { username: 'admincoopasaportes', password: 'coopasaportes2026#' });
    expect(locked.status).toBe(429);
    expect(locked.body.code).toBe('LOGIN_LOCKED');
  });

  it('cuenta nueva exige cambio de contraseña antes de operar', async () => {
    const { h, t } = await ctx();
    const created = await post(h, t, '/users', { username: 'nueva.gerente', display_name: 'Nueva', role: 'OPERADOR', password: 'Temporal2026x' });
    expect(created.status).toBe(200);
    const first = await h.login('nueva.gerente', 'Temporal2026x');
    expect((await h.call(first, 'GET', '/members')).body.code).toBe('MUST_CHANGE_PASSWORD');
    const changed = await post(h, first, '/auth/change-password', { current_password: 'Temporal2026x', new_password: 'Definitiva2026y' });
    expect(changed.status).toBe(200);
    // Con sesiones en la base, cambiar la contraseña cierra las sesiones abiertas y entrega una nueva.
    const tok = (changed.body.data.token as string | undefined) ?? first;
    if (changed.body.data.token) expect((await h.call(first, 'GET', '/members')).status).toBe(401);
    expect((await h.call(tok, 'GET', '/members')).status).toBe(200);
  });

  it('logout revoca el token', async () => {
    const h = await makeHarness();
    const t = await h.login();
    await post(h, t, '/auth/logout');
    expect((await h.call(t, 'GET', '/auth/me')).status).toBe(401);
  });
});

describe('permisos por acción', () => {
  it('el operador no aprueba, no gestiona usuarios ni productos; sí cobra', async () => {
    const { h, t, members, normal, aportaciones } = await ctx();
    const op = await h.login('operador.demo', 'Operador2026#demo');
    const loans = (await h.call(t, 'GET', '/loans?status=SOLICITADO')).body.data as Any[];
    expect((await post(h, op, `/loans/${loans[0]!.id}/approve`)).status).toBe(403);
    expect((await h.call(op, 'GET', '/users')).status).toBe(403);
    expect((await post(h, op, `/products/${normal.id}/new-version`)).status).toBe(403);
    expect((await h.call(op, 'GET', '/backup/export')).status).toBe(403);
    const m = members.find((x) => x.code === 'AF-0007')!;
    const rec = await post(h, op, '/receipts', { member_id: m.id, business_date: '2026-10-16', account_id: aportaciones.id, method: 'EFECTIVO', proof_data_url: DEMO_PROOF, lines: [{ type: 'CONTRIBUTION', amount: '100.00' }], idempotency_key: 'op-receipt-0001' });
    expect(rec.status).toBe(200);
  });

  it('un técnico no puede conceder capacidades financieras que no posee', async () => {
    const { h, t } = await ctx();
    await post(h, t, '/users', { username: 'tecnico1', display_name: 'Técnico', role: 'ADMIN_TECNICO', extra_permissions: ['users.manage'], password: 'Tecnico2026xx' });
    const tok = await changedLogin(h, 'tecnico1', 'Tecnico2026xx', 'Tecnico2026yy');
    const r = await post(h, tok, '/users', { username: 'otro.usuario', display_name: 'Otro', role: 'OPERADOR', extra_permissions: ['loans.approve'], password: 'Otro2026passw' });
    expect(r.status).toBe(403);
    expect((await h.call(tok, 'GET', '/users')).status).toBe(200);
    expect((await h.call(tok, 'GET', '/members')).status).toBe(403);
  });
});

describe('productos: tasas y gastos configurables', () => {
  it('un producto sin tasa no se puede aprobar ni activar; tasa 0 es válida', async () => {
    const { h, t, normal } = await ctx();
    const base = { name: 'Préstamo X', annual_nominal_rate: null, minimum_principal: '1000.00', maximum_principal: '9000.00', minimum_installments: 3, maximum_installments: 12,
      repayment_frequency: 'MONTHLY', amortization_method: 'LEVEL_PAYMENT', interest_basis: 'PERIODIC_PRORATA', late_interest: { enabled: false, annual_nominal_rate: null, grace_days: null, allow_concurrent_ordinary_interest: false },
      max_active_loans_per_member: 1, guarantee_pct_of_contributions: null, approval_reference: null };
    const nv = (await post(h, t, `/products/${normal.id}/new-version`)).body.data;
    expect(nv.status).toBe('DRAFT');
    expect((await post(h, t, `/products/${nv.id}/activate`)).status).toBe(409);
    const nullRate = await h.call(t, 'PUT', `/products/${nv.id}`, { annual_nominal_rate: null });
    expect(nullRate.status).toBe(200);
    const bad = await post(h, t, `/products/${nv.id}/approve`);
    expect(bad.status).toBe(422);
    expect(Object.values(bad.body.fields).join(' ')).toContain('Tasa de interés pendiente');
    const zero = await h.call(t, 'PUT', `/products/${nv.id}`, { annual_nominal_rate: '0' });
    expect(zero.body.data.annual_nominal_rate).toBe('0');
    expect((await post(h, t, `/products/${nv.id}/approve`)).status).toBe(200);
    void base;
  });

  it('versión aprobada/activa es inmutable', async () => {
    const { h, t, normal } = await ctx();
    const r = await h.call(t, 'PUT', `/products/${normal.id}`, { annual_nominal_rate: '0.99' });
    expect(r.status).toBe(409);
    expect(r.body.code).toBe('PRODUCT_IMMUTABLE');
  });

  it('cambiar la tasa y el gasto en una nueva versión no altera préstamos existentes', async () => {
    const { h, t, get, normal, cuentaNormal } = await ctx();
    const before = ((await get('/loans?status=DESEMBOLSADO')) as Any[])[0]!;
    expect(before.contract.rate).toBe('0.12');
    const nv = (await post(h, t, `/products/${normal.id}/new-version`)).body.data;
    const upd = await h.call(t, 'PUT', `/products/${nv.id}`, {
      annual_nominal_rate: '0.15',
      fees: [{ code: 'GASTO_ADMIN', name: 'Gasto admin', kind: 'PERCENT', value: '0.03', base: 'PRINCIPAL', timing: 'DEDUCTED_AT_DISBURSEMENT', enabled: true }]});
    expect(upd.status).toBe(200);
    expect((await post(h, t, `/products/${nv.id}/approve`)).status).toBe(200);
    const act = await post(h, t, `/products/${nv.id}/activate`);
    expect(act.body.data.status).toBe('ACTIVE');
    const all = (await get('/products')) as Any[];
    expect(all.filter((p) => p.product_code === 'NORMAL' && p.status === 'ACTIVE')).toHaveLength(1);
    expect(all.find((p) => p.id === normal.id)?.status).toBe('RETIRED');
    const after = ((await get('/loans?status=DESEMBOLSADO')) as Any[])[0]!;
    expect(after.contract.rate).toBe('0.12');
    expect(after.contract.simulation.schedule_hash).toBe(before.contract.simulation.schedule_hash);
    expect(after.contract.fees[0].value).toBe('0.02');
    // La nueva versión sí aplica a solicitudes nuevas (tasa 15 %, gasto 3 %)
    const sim = await post(h, t, '/loans/simulate', { product_id: nv.id, principal: '10000.00', installments: 12, disbursement_date: '2026-10-16' });
    expect(sim.body.data.annual_nominal_rate).toBe('0.15');
    expect(sim.body.data.net_disbursed).toBe('9700.00');
    void cuentaNormal;
  });
});

describe('sello de seguridad de los documentos de préstamo', () => {
  it('cada etapa tiene su código; los códigos impresos siguen verificándose después; uno inventado no', async () => {
    const { h, t, get, members, normal, cuentaNormal } = await ctx();
    const m = members.find((x) => x.code === 'AF-0003')!;
    const loan = (await post(h, await opOf(h), '/loans', { product_id: normal.id, member_id: m.id, principal: '5000.00', installments: 6, disbursement_date: '2026-10-16', purpose: 'Sello', idempotency_key: 'loan-seal-0001' })).body.data;
    const s1 = await get(`/loans/${loan.id}/seal`);
    expect(s1).toMatchObject({ stage: 'SOLICITUD', algorithm: 'coopasaportes-SELLO-v1' });
    expect(s1.code).toMatch(/^[0-9A-HJKMNP-TV-Z]{5}-[0-9A-HJKMNP-TV-Z]{5}-[0-9A-HJKMNP-TV-Z]{5}$/);
    expect(s1.seed).toMatch(/^[0-9a-f]{64}$/);
    expect((await get(`/loans/${loan.id}/seal`)).code).toBe(s1.code);
    await post(h, t, `/loans/${loan.id}/approve`);
    const s2 = await get(`/loans/${loan.id}/seal`);
    expect(s2.stage).toBe('APROBACION');
    await post(h, t, `/loans/${loan.id}/disburse`, { account_id: cuentaNormal.id });
    const s3 = await get(`/loans/${loan.id}/seal`);
    expect(s3.stage).toBe('DESEMBOLSO');
    expect(new Set([s1.code, s2.code, s3.code]).size).toBe(3);
    const v1 = await get(`/documents/verify?code=${encodeURIComponent(s1.code.toLowerCase().replace(/-/g, ' '))}`);
    expect(v1).toMatchObject({ valid: true, stage: 'SOLICITUD', number: loan.number, status: 'DESEMBOLSADO', member_code: 'AF-0003' });
    expect((await get(`/documents/verify?code=${s3.code}`)).stage).toBe('DESEMBOLSO');
    const fake = s3.code.slice(0, -1) + (s3.code.endsWith('0') ? '1' : '0');
    expect(await get(`/documents/verify?code=${fake}`)).toEqual({ valid: false });
  });
});

describe('recorrido de crédito y asientos', () => {
  it('simular -> solicitar -> aprobar -> desembolsar -> cobrar -> recibo, con asientos balanceados', async () => {
    const { h, t, get, members, normal, cuentaNormal } = await ctx();
    const m = members.find((x) => x.code === 'AF-0003')!;
    const sim = await post(h, t, '/loans/simulate', { product_id: normal.id, principal: '10000.00', installments: 12, disbursement_date: '2026-10-16' });
    expect(sim.status).toBe(200);
    expect(sim.body.data.rows[0].payment).toBe('888.49');
    expect(sim.body.data.net_disbursed).toBe('9800.00');
    const apply = await post(h, await opOf(h), '/loans', { product_id: normal.id, member_id: m.id, principal: '10000.00', installments: 12, disbursement_date: '2026-10-16', purpose: 'Prueba', idempotency_key: 'loan-apply-0001' });
    expect(apply.status).toBe(200);
    const loan = apply.body.data;
    const again = await post(h, await opOf(h), '/loans', { product_id: normal.id, member_id: m.id, principal: '10000.00', installments: 12, disbursement_date: '2026-10-16', purpose: 'Prueba', idempotency_key: 'loan-apply-0001' });
    expect(again.body.data.id).toBe(loan.id);
    const approved = await post(h, t, `/loans/${loan.id}/approve`);
    expect(approved.body.data.status).toBe('APROBADO');
    expect(approved.body.data.contract.rate).toBe('0.12');
    expect(approved.body.data.guarantee_reserved).toBe('500.00');
    const aportacionesBefore = cuentaNormal.balance;
    const dis = await post(h, t, `/loans/${loan.id}/disburse`, { account_id: cuentaNormal.id });
    expect(dis.body.data.status).toBe('DESEMBOLSADO');
    expect((await post(h, t, `/loans/${loan.id}/disburse`, { account_id: cuentaNormal.id })).status).toBe(409);
    const acc = ((await get('/accounts')) as Any[]).find((a) => a.id === cuentaNormal.id)!;
    expect(new Decimal(aportacionesBefore).minus(acc.balance).toFixed(2)).toBe('9800.00');
    const payoff = await h.call(t, 'GET', `/loans/${loan.id}/payoff`);
    expect(payoff.body.data.total).toBe('10000.00');
    const rec = await post(h, t, '/receipts', { member_id: m.id, business_date: '2026-10-16', account_id: cuentaNormal.id, method: 'EFECTIVO', proof_data_url: DEMO_PROOF, lines: [{ type: 'LOAN', loan_id: loan.id, amount: '1000.00' }], idempotency_key: 'receipt-0001' });
    expect(rec.status).toBe(200);
    expect(rec.body.data.folio).toMatch(/^REC-2026-\d{6}$/);
    expect(rec.body.data.allocations).toEqual([{ loan_id: loan.id, component: 'CAPITAL', amount: '1000.00' }]);
    // Comprobante en la carpeta del préstamo: prestamos/<tipo>/<número>/.
    const folder = { NORMAL: 'general', aportaciones: RAPIDO: MORA: 'reestructura_mora' }[loan.product_code as string];
    expect(rec.body.data.proof.path).toMatch(new RegExp(`^documents/socios/[a-z0-9_]+/prestamos/${folder}/${loan.number.toLowerCase().replace(/[^a-z0-9]+/g, '_')}/[a-z0-9_]+_prestamo_${folder}_`));
    const detail = await get(`/loans/${loan.id}`);
    expect(detail.summary.outstanding).toBe('9000.00');
    const over = await post(h, t, '/receipts', { member_id: m.id, business_date: '2026-10-16', account_id: cuentaNormal.id, method: 'EFECTIVO', proof_data_url: DEMO_PROOF, lines: [{ type: 'LOAN', loan_id: loan.id, amount: '9001.00' }], idempotency_key: 'receipt-0002' });
    // Centavos de más al cancelar sí se aceptan (a favor de la cooperativa); L 1.00 o más, no.
    expect(over.status).toBe(422);
    expect(over.body.code).toBe('EXCESS_NOT_ALLOWED');

    const snap = await h.files();
    let entries = 0;
    for (const [p, c] of snap.files) {
      if (!p.startsWith('journals/')) continue;
      for (const e of JSON.parse(c) as Any[]) {
        entries++;
        const d = e.lines.reduce((a: Decimal, l: Any) => a.plus(l.debit), new Decimal(0));
        const cr = e.lines.reduce((a: Decimal, l: Any) => a.plus(l.credit), new Decimal(0));
        expect(d.toFixed(2), e.description).toBe(cr.toFixed(2));
      }
    }
    expect(entries).toBeGreaterThan(20);
  });

  it('gastos deducidos: asiento de desembolso separa neto y gastos', async () => {
    const { h, t, get, members } = await ctx();
    const products = (await get('/products')) as Any[];
    const rapido = products.find((p) => p.product_code === && p.status === 'ACTIVE')!;
    const accounts = (await get('/accounts')) as Any[];
    const cuentaRapido = accounts.find((a) => a.code === )!;
    const m = members.find((x) => x.code === 'AF-0004')!;
    const l = (await post(h, await opOf(h), '/loans', { product_id: rapido.id, member_id: m.id, principal: '3000.00', installments: 3, disbursement_date: '2026-10-16', purpose: 'Prueba', idempotency_key: 'loan-rapido-001' })).body.data;
    await post(h, t, `/loans/${l.id}/approve`);
    const d = await post(h, t, `/loans/${l.id}/disburse`, { account_id: cuentaRapido.id });
    expect(d.status).toBe(200);
    const journal = (await get('/journal')) as Any[];
    const e = journal.find((x) => x.description === `Desembolso ${l.number}`)!;
    const byAcc = Object.fromEntries(e.lines.map((x: Any) => [x.account, x]));
    expect(byAcc.CARTERA_CREDITOS.debit).toBe('3000.00');
    expect(byAcc['TESORERIA:RAPIDO'].credit).toBe('2900.00');
    expect(byAcc.INGRESO_GASTOS_ADMINISTRATIVOS.credit).toBe('100.00');
  });

  it('elegibilidad: afiliado en borrador, garantía insuficiente y campaña cerrada', async () => {
    const { h, t, members, normal, get } = await ctx();
    const draft = members.find((x) => x.status === 'BORRADOR')!;
    const r1 = await post(h, t, '/loans', { product_id: normal.id, member_id: draft.id, principal: '2000.00', installments: 6, disbursement_date: '2026-10-16', purpose: 'Prueba', idempotency_key: 'loan-elig-0001' });
    expect(r1.body.code).toBe('MEMBER_NOT_ACTIVE');
    const m = members.find((x) => x.code === 'AF-0005')!;
    const r2 = await post(h, t, '/loans', { product_id: normal.id, member_id: m.id, principal: '50000.00', installments: 12, disbursement_date: '2026-10-16', purpose: 'Prueba', idempotency_key: 'loan-elig-0002' });
    expect(r2.body.code).toBe('INSUFFICIENT_GUARANTEE');
    const r3 = await post(h, t, '/loans', { product_id: normal.id, member_id: m.id, principal: '500.00', installments: 6, disbursement_date: '2026-10-16', purpose: 'Prueba', idempotency_key: 'loan-elig-0003' });
    expect(r3.status).toBe(422); // fuera del mínimo del producto
    void get;
  });

  it('doble aprobación por encima del umbral exige otra persona', async () => {
    const { h, t, get, members, normal } = await ctx();
    await h.call(t, 'PUT', '/settings', { require_dual_approval_above: '4000.00' });
    const m = members.find((x) => x.code === 'AF-0006')!;
    const l = (await post(h, await opOf(h), '/loans', { product_id: normal.id, member_id: m.id, principal: '5000.00', installments: 6, disbursement_date: '2026-10-16', purpose: 'Prueba', idempotency_key: 'loan-dual-0001' })).body.data;
    expect((await post(h, t, `/loans/${l.id}/approve`)).body.data.status).toBe('EN_REVISION');
    expect((await post(h, t, `/loans/${l.id}/approve`)).body.code).toBe('DUAL_APPROVAL_SAME_PERSON');
    void get;
  });

  it('campaña navideña: ventana de solicitud y pago único con interés ACT/365', async () => {
    const { h, t, get, members, products } = await ctx();
    const nav = products.find((p) => p.product_code === )!;
    const sim = await post(h, t, '/loans/simulate', { product_id: nav.id, principal: '5000.00', disbursement_date: '2026-10-16' });
    expect(sim.body.data.rows).toHaveLength(1);
    expect(sim.body.data.rows[0].due_date).toBe('2026-12-15');
    expect(sim.body.data.total_interest).toBe('98.63');
    expect(sim.body.data.rows[0].payment).toBe('5098.63');
    const late = await makeHarness({ now: new Date('2026-12-10T18:00:00Z') });
    const lt = await late.login();
    const lp = ((await late.call(lt, 'GET', '/products')).body.data as Any[]).find((p) => p.product_code === )!;
    const lm = ((await late.call(lt, 'GET', '/members')).body.data as Any[])[2]!;
    const r = await post(late, lt, '/loans', { product_id: lp.id, member_id: lm.id, principal: '2000.00', disbursement_date: '2026-12-10', purpose: 'Prueba', idempotency_key: 'loan-nav-0001' });
    expect(r.body.code).toBe('CAMPAIGN_CLOSED');
    void get; void members;
  });
});

describe('devengo, recibos y reversos', () => {
  it('el devengo es idempotente y coincide con la consulta transitoria', async () => {
    const { h, t, get } = await ctx();
    const loan = ((await get('/loans?status=DESEMBOLSADO')) as Any[])[0]!;
    expect(loan.summary.overdue_days).toBeGreaterThan(0);
    expect(new Decimal(loan.summary.late).gt(0)).toBe(true);
    const run1 = await post(h, t, '/jobs/accrue', {});
    expect(run1.body.data.loans).toBe(1);
    const run2 = await post(h, t, '/jobs/accrue', {});
    expect(run2.body.data.loans).toBe(0);
    const after = await get(`/loans/${loan.id}`);
    expect(after.summary.interest).toBe(loan.summary.interest);
    expect(after.summary.late).toBe(loan.summary.late);
    expect(after.accrual.through).toBe('2026-10-16');
  });

  it('cobro parcial sobre préstamo en mora aplica gastos, mora, interés y capital en orden', async () => {
    const { h, t, get, cuentaNormal } = await ctx();
    const loan = ((await get('/loans?status=DESEMBOLSADO')) as Any[])[0]!;
    const due = loan.summary;
    const amount = new Decimal(due.late).plus(due.interest).plus(50).toFixed(2);
    const rec = await post(h, t, '/receipts', { member_id: loan.member_id, business_date: '2026-10-16', account_id: cuentaNormal.id, method: 'DEPOSITO', proof_data_url: DEMO_PROOF, lines: [{ type: 'LOAN', loan_id: loan.id, amount }], idempotency_key: 'receipt-mora-01' });
    expect(rec.status).toBe(200);
    const comps = Object.fromEntries((rec.body.data.allocations as Any[]).map((a) => [a.component, a.amount]));
    expect(comps.LATE).toBe(due.late);
    expect(comps.INTEREST).toBe(due.interest);
    expect(comps.CAPITAL).toBe('50.00');
  });

  it('idempotencia de recibos: reintento no duplica el saldo; contenido distinto es 409', async () => {
    const { h, t, get, members, aportaciones } = await ctx();
    const m = members.find((x) => x.code === 'AF-0008')!; // sin pagar el período actual
    const body = { member_id: m.id, business_date: '2026-10-16', account_id: aportaciones.id, method: 'EFECTIVO', proof_data_url: DEMO_PROOF, lines: [{ type: 'CONTRIBUTION', amount: '200.00' }], idempotency_key: 'receipt-idem-01' };
    const a = await post(h, t, '/receipts', body);
    const b = await post(h, t, '/receipts', body);
    expect(b.body.data.id).toBe(a.body.data.id);
    expect(b.body.command_id).toBe(a.body.command_id);
    const c = await post(h, t, '/receipts', { ...body, lines: [{ type: 'CONTRIBUTION', amount: '300.00' }] });
    expect(c.status).toBe(409);
    const second = await post(h, t, '/receipts', { ...body, lines: [{ type: 'CONTRIBUTION', amount: '300.00' }], idempotency_key: 'receipt-idem-02' });
    expect(second.status).toBe(200);
    const prof = await get(`/members/${m.id}/profile`);
    const cur = prof.contributions.obligations.find((o: Any) => o.period === '2026-10');
    expect(cur.paid).toBe('500.00');
    expect(cur.status).toBe('PAGADA');
    // Sin aportes adicionales: la aportación general del mes ya está pagada y no se registra dos veces.
    const before = (await get(`/members/${m.id}/savings`)).balances.regular;
    const over = await post(h, t, '/receipts', { ...body, lines: [{ type: 'CONTRIBUTION', amount: '1.00' }], idempotency_key: 'receipt-idem-03' });
    expect(over.body.code).toBe('DUPLICATE_CONTRIBUTION');
    expect((await get(`/members/${m.id}/savings`)).balances.regular).toBe(before);
    // El aportaciones sí admite otro abono.
    const nav = await post(h, t, '/receipts', { ...body, lines: [{ type: amount: '1.00' }], idempotency_key: 'receipt-idem-04' });
    expect(nav.status).toBe(200);
    // Su comprobante va a la carpeta del aportaciones del socio, aparte de las aportaciones.
    expect(nav.body.data.proof.path).toMatch(/^documents\/socios\/[a-z0-9_]+\/ahorro\/aportaciones\/[a-z0-9_]+_ahorro_aportaciones_/);
  });

  it('cobro sin comprobante: solo gerencia, queda pendiente con motivo, se lista y se subsana una sola vez', async () => {
    const { h, t, get, members, aportaciones } = await ctx();
    const m = members.find((x) => x.code === 'AF-0008')!;
    const base = { member_id: m.id, business_date: '2026-10-16', account_id: aportaciones.id, method: 'DEPOSITO', lines: [{ type: amount: '700.00' }] };
    const motivo = 'Depósito histórico: la boleta no está en el archivo';
    expect((await post(h, t, '/receipts', { ...base, idempotency_key: 'pendiente-00' })).body.code).toBe('PROOF_REQUIRED');
    expect((await post(h, t, '/receipts', { ...base, proof_data_url: DEMO_PROOF, proof_pending_reason: motivo, idempotency_key: 'pendiente-01' })).body.code).toBe('PROOF_AND_PENDING');
    // Caja siempre adjunta el comprobante.
    const op = await h.login('operador.demo', 'Operador2026#demo');
    expect((await post(h, op, '/receipts', { ...base, proof_pending_reason: motivo, idempotency_key: 'pendiente-03' })).status).toBe(403);
    const r = await post(h, t, '/receipts', { ...base, proof_pending_reason: motivo, idempotency_key: 'pendiente-02' });
    expect(r.status).toBe(200);
    expect(r.body.data.proof).toBeUndefined();
    expect(r.body.data.proof_pending).toMatchObject({ reason: motivo, by: 'admincoopasaportes' });
    expect((await get(`/members/${m.id}/savings`)).balances.aportaciones).toBe('700.00');
    expect((await get('/receipts?proof_pending=1')).map((x: Any) => x.id)).toEqual([r.body.data.id]);
    expect((await h.call(t, 'GET', `/receipts/${r.body.data.id}/proof`)).status).toBe(404);

    // Subsanar (caja puede): el comprobante va a la carpeta del aportaciones del socio; la marca queda como constancia.
    const fix = await post(h, op, `/receipts/${r.body.data.id}/proof`, { proof_data_url: DEMO_PROOF });
    expect(fix.status).toBe(200);
    expect(fix.body.data.proof.path).toMatch(/\/ahorro\/aportaciones\/[a-z0-9_]+_ahorro_aportaciones_2026-10-16_/);
    const again = await get(`/receipts/${r.body.data.id}`);
    expect(again.proof_pending.reason).toBe(motivo);
    expect(again.proof.path).toBe(fix.body.data.proof.path);
    expect((await h.call(t, 'GET', `/receipts/${r.body.data.id}/proof`)).body.data.data_url).toBe(DEMO_PROOF);
    expect(await get('/receipts?proof_pending=1')).toEqual([]);
    expect((await post(h, t, `/receipts/${r.body.data.id}/proof`, { proof_data_url: DEMO_PROOF })).body.code).toBe('PROOF_EXISTS');
    const consulta = await h.login('consulta.demo', 'Consulta2026#demo');
    expect((await post(h, consulta, `/receipts/${r.body.data.id}/proof`, { proof_data_url: DEMO_PROOF })).status).toBe(403);
  });

  it('reverso: restaura saldos, rechaza doble reverso y bloquea con dependencias posteriores', async () => {
    const { h, t, get, members, aportaciones } = await ctx();
    const m = members.find((x) => x.code === 'AF-0009')!;
    const pay = (amount: string, key: string) => post(h, t, '/receipts', { member_id: m.id, business_date: '2026-10-16', account_id: aportaciones.id, method: 'EFECTIVO', proof_data_url: DEMO_PROOF, lines: [{ type: 'CONTRIBUTION', amount }], idempotency_key: key });
    const r1 = (await pay('200.00', 'rev-test-0001')).body.data;
    const r2 = (await pay('100.00', 'rev-test-0002')).body.data;
    const blocked = await post(h, t, `/receipts/${r1.id}/reverse`, { reason: 'Error de digitación' });
    expect(blocked.status).toBe(409);
    expect(blocked.body.code).toBe('REVERSAL_BLOCKED');
    const aportacionesBefore = ((await get('/accounts')) as Any[]).find((a) => a.code === 'APORTACIONES')!.balance;
    expect((await post(h, t, `/receipts/${r2.id}/reverse`, { reason: 'Error de digitación' })).status).toBe(200);
    expect((await post(h, t, `/receipts/${r2.id}/reverse`, { reason: 'Otra vez' })).body.code).toBe('ALREADY_REVERSED');
    const aportacionesAfter = ((await get('/accounts')) as Any[]).find((a) => a.code === 'APORTACIONES')!.balance;
    expect(new Decimal(aportacionesBefore).minus(aportacionesAfter).toFixed(2)).toBe('100.00');
    const prof = await get(`/members/${m.id}/profile`);
    expect(prof.contributions.obligations.find((o: Any) => o.period === '2026-10').paid).toBe('200.00');
    expect((await post(h, t, `/receipts/${r1.id}/reverse`, { reason: 'Ahora sí' })).status).toBe(200);
  });

  it('todo cobro exige la foto del comprobante; se guarda fuera del snapshot y se consulta aparte', async () => {
    const { h, t, get, members, aportaciones } = await ctx();
    const m = members.find((x) => x.code === 'AF-0008')!;
    const body = { member_id: m.id, business_date: '2026-10-16', account_id: aportaciones.id, method: 'DEPOSITO', lines: [{ type: 'CONTRIBUTION', amount: '100.00' }] };
    const aportacionesBefore = ((await get('/accounts')) as Any[]).find((a) => a.code === 'APORTACIONES')!.balance;

    const missing = await post(h, t, '/receipts', { ...body, idempotency_key: 'proof-test-01' });
    expect(missing.status).toBe(422);
    expect(missing.body.code).toBe('PROOF_REQUIRED');
    expect(missing.body.fields.proof_data_url).toBe('Adjunte el comprobante de pago');
    const fake = `data:image/png;base64,${Buffer.from('esto no es una imagen png').toString('base64')}`;
    const bad = await post(h, t, '/receipts', { ...body, proof_data_url: fake, idempotency_key: 'proof-test-02' });
    expect(bad.status).toBe(422);
    expect(bad.body.code).toBe('INVALID_PROOF');
    expect(((await get('/accounts')) as Any[]).find((a) => a.code === 'APORTACIONES')!.balance).toBe(aportacionesBefore);

    const ok = await post(h, t, '/receipts', { ...body, proof_data_url: DEMO_PROOF, idempotency_key: 'proof-test-03' });
    expect(ok.status).toBe(200);
    const rec = ok.body.data;
    expect(rec.proof).toMatchObject({ content_type: 'image/png', uploaded_by: 'admincoopasaportes' });
    expect(JSON.stringify(rec)).not.toContain('base64');

    const op = await h.login('operador.demo', 'Operador2026#demo');
    const proof = await h.call(op, 'GET', `/receipts/${rec.id}/proof`);
    expect(proof.status).toBe(200);
    expect(proof.body.data.data_url).toBe(DEMO_PROOF);
    expect((await h.call(null, 'GET', `/receipts/${rec.id}/proof`)).status).toBe(401);

    const snap = await h.files();
    expect([...snap.files.keys()].some((k) => k.startsWith('documents/'))).toBe(false);
    // Pago solo de aportaciones: carpeta del socio, ahorro general, fecha y folio en el nombre.
    expect(rec.proof.path).toMatch(new RegExp(`^documents/socios/[a-z0-9_]+/ahorro/general/[a-z0-9_]+_ahorro_general_${rec.business_date}_${rec.folio.toLowerCase().replace(/-/g, '_')}\\.png$`));
    expect(await h.blob(rec.proof.path)).toBe(DEMO_PROOF);
  });

  it('el comprobante también puede ser PDF; se verifica que el contenido sea un PDF', async () => {
    const { h, t, members, aportaciones } = await ctx();
    const m = members.find((x) => x.code === 'AF-0008')!;
    const body = { member_id: m.id, business_date: '2026-10-16', account_id: aportaciones.id, method: 'TRANSFERENCIA', lines: [{ type: 'CONTRIBUTION', amount: '100.00' }] };
    const asPdf = (text: string) => `data:application/pdf;base64,${Buffer.from(text, 'latin1').toString('base64')}`;
    const pdf = asPdf('%PDF-1.4\n1 0 obj << /Type /Catalog >> endobj\ntrailer << /Root 1 0 R >>\n%%EOF\n');

    const fake = await post(h, t, '/receipts', { ...body, proof_data_url: asPdf('no soy un pdf, solo texto'), idempotency_key: 'proof-pdf-01' });
    expect(fake.status).toBe(422);
    expect(fake.body.code).toBe('INVALID_PROOF');
    const word = await post(h, t, '/receipts', { ...body, proof_data_url: `data:application/msword;base64,${Buffer.from('x').toString('base64')}`, idempotency_key: 'proof-pdf-02' });
    expect(word.status).toBe(400);

    const ok = await post(h, t, '/receipts', { ...body, proof_data_url: pdf, idempotency_key: 'proof-pdf-03' });
    expect(ok.status).toBe(200);
    expect(ok.body.data.proof.content_type).toBe('application/pdf');
    const proof = await h.call(t, 'GET', `/receipts/${ok.body.data.id}/proof`);
    expect(proof.body.data).toMatchObject({ content_type: 'application/pdf', data_url: pdf });
  });
});

describe('dinero para prestar (cuentas de caja y bancos)', () => {
  it('es el saldo de las cuentas: los aportes y pagos lo suben y las entregas lo bajan', async () => {
    const { h, t, get, members, normal, cuentaNormal, aportaciones } = await ctx();
    const total = async () => (await get('/funds')).total as string;
    const cents = (v: string) => Math.round(Number(v) * 100);
    const start = await get('/funds');
    expect(start.accounts.length).toBeGreaterThan(0);
    expect(cents(start.total)).toBe(start.accounts.reduce((a: number, x: Any) => a + cents(x.balance), 0));

    const m = members.find((x) => x.code === 'AF-0008')!; // sin pagar el período actual
    const aporte = await post(h, t, '/receipts', { member_id: m.id, business_date: '2026-10-16', account_id: aportaciones.id, method: 'EFECTIVO', proof_data_url: DEMO_PROOF, lines: [{ type: 'CONTRIBUTION', amount: '500.00' }], idempotency_key: 'lend-aporte-01' });
    expect(aporte.status).toBe(200);
    expect(cents(await total())).toBe(cents(start.total) + 50000);

    const loan = (await post(h, await opOf(h), '/loans', { product_id: normal.id, member_id: m.id, principal: '10000.00', installments: 12, disbursement_date: '2026-10-16', purpose: 'Prueba', idempotency_key: 'lend-loan-0001' })).body.data;
    await post(h, t, `/loans/${loan.id}/approve`);
    const approved = await get('/funds');
    expect(approved.committed).toBe('9800.00');
    expect(cents(approved.available_after_committed)).toBe(cents(approved.total) - 980000);
    expect((await post(h, t, `/loans/${loan.id}/disburse`, { account_id: cuentaNormal.id })).status).toBe(200);
    expect(await get('/funds')).toMatchObject({ committed: '0.00' });
    expect(cents(await total())).toBe(cents(approved.total) - 980000);

    const pago = await post(h, t, '/receipts', { member_id: m.id, business_date: '2026-10-16', account_id: cuentaNormal.id, method: 'EFECTIVO', proof_data_url: DEMO_PROOF, lines: [{ type: 'LOAN', loan_id: loan.id, amount: '1000.00' }], idempotency_key: 'lend-receipt-01' });
    expect(pago.status).toBe(200);
    expect(cents(await total())).toBe(cents(approved.total) - 980000 + 100000);
    const moves = (await get(`/funds/moves?account_id=${cuentaNormal.id}`)) as Any[];
    expect(moves.every((x) => x.account_id === cuentaNormal.id)).toBe(true);
    expect(moves.some((x) => x.delta === '1000.00')).toBe(true);
    expect(moves.some((x) => x.delta === '-9800.00')).toBe(true);
  });
});

describe('unificar cuentas y trasladar dinero', () => {
  it('une los saldos en una cuenta nueva, desactiva las de origen y el traslado mueve el dinero con su asiento', async () => {
    const { h, t, get, accounts } = await ctx();
    const cents = (v: string) => Math.round(Number(v) * 100);
    const [a, b, c] = (accounts as Any[]).filter((x) => x.code !== );
    const nav = (accounts as Any[]).find((x) => x.code === )!;
    const before = await get('/funds');
    const merged = await post(h, t, '/accounts/merge', { source_ids: [a!.id, b!.id], code: 'general', name: 'General', kind: 'BANCO' });
    expect(merged.status).toBe(200);
    expect(merged.body.data).toMatchObject({ code: 'GENERAL', active: true, opening_balance: '0.00' });
    expect(cents(merged.body.data.balance)).toBe(cents(a!.balance) + cents(b!.balance));
    const after = (await get('/accounts')) as Any[];
    for (const x of [a, b]) expect(after.find((y) => y.id === x!.id)).toMatchObject({ active: false, balance: '0.00' });
    expect((await get('/funds')).total).toBe(before.total);
    const entry = ((await get('/journal')) as Any[]).find((j) => j.description.startsWith('Unificación de cuentas en GENERAL'))!;
    expect(entry.lines.some((l: Any) => l.account === 'TESORERIA:GENERAL')).toBe(true);

    expect((await post(h, t, '/accounts/merge', { source_ids: [a!.id, c!.id], code: 'OTRA', name: 'Otra', kind: 'CAJA' })).body.code).toBe('ACCOUNT_INACTIVE');
    expect((await post(h, t, '/accounts/merge', { source_ids: [c!.id, merged.body.data.id], code: 'GENERAL', name: 'Repetida', kind: 'CAJA' })).status).toBe(409);

    const tr = await post(h, t, '/accounts/transfer', { from_id: merged.body.data.id, to_id: nav.id, amount: '100.00', reason: 'Separar el aportaciones' });
    expect(tr.status).toBe(200);
    expect(cents(tr.body.data.to.balance)).toBe(cents(nav.balance) + 10000);
    expect(cents(tr.body.data.from.balance)).toBe(cents(merged.body.data.balance) - 10000);
    expect((await get('/funds')).total).toBe(before.total);
    expect((await post(h, t, '/accounts/transfer', { from_id: nav.id, to_id: merged.body.data.id, amount: '999999999.00', reason: 'Demasiado' })).body.code).toBe('INSUFFICIENT_FUNDS');
    expect((await post(h, t, '/accounts/transfer', { from_id: a!.id, to_id: nav.id, amount: '1.00', reason: 'Inactiva' })).body.code).toBe('ACCOUNT_INACTIVE');
  });
});

describe('cuentas por producto y bitácora de movimientos', () => {
  const PASS = 'Temporal2026x';
  const account = async (h: Harness, t: string, username: string, scope: string[]) => {
    const r = await post(h, t, '/users', { username, display_name: username, role: 'OPERADOR', extra_permissions: ['loans.disburse'], product_scope: scope, password: PASS });
    expect(r.status).toBe(200);
    expect(r.body.data.product_scope).toEqual(scope);
    return changedLogin(h, username, PASS, 'Definitiva2026y');
  };

  it('cada cuenta opera solo su producto, el administrador general aprueba y la bitácora la revisa otra persona', async () => {
    const { h, t, get, members, normal, cuentaNormal } = await ctx();
    const general = await account(h, t, 'prestamo.general', ['NORMAL']);
    const spin = await account(h, t, 'spinoff', []);
    const m = members.find((x) => x.code === 'AF-0008')!;
    const request = (tok: string, key: string) => post(h, tok, '/loans', { product_id: normal.id, member_id: m.id, principal: '10000.00', installments: 12, disbursement_date: '2026-10-16', purpose: 'Prueba', idempotency_key: key });

    const denied = await request(spin, 'scope-loan-01');
    expect(denied.status).toBe(403);
    expect(denied.body.message).toMatch(/opera solo General/);
    const loan = (await request(general, 'scope-loan-02')).body.data;
    expect(loan.status).toBe('SOLICITADO');
    expect((await post(h, general, `/loans/${loan.id}/approve`)).status).toBe(403); // la aprobación es del administrador general
    expect((await post(h, t, `/loans/${loan.id}/approve`)).status).toBe(200);
    expect((await post(h, spin, `/loans/${loan.id}/disburse`, { account_id: cuentaNormal.id })).status).toBe(403);
    expect((await post(h, general, `/loans/${loan.id}/disburse`, { account_id: cuentaNormal.id })).status).toBe(200);
    const aporte = (tok: string, key: string) => post(h, tok, '/receipts', { member_id: m.id, business_date: '2026-10-16', account_id: cuentaNormal.id, method: 'EFECTIVO', proof_data_url: DEMO_PROOF, lines: [{ type: 'CONTRIBUTION', amount: '500.00' }], idempotency_key: key });
    expect((await aporte(spin, 'scope-rec-001')).status).toBe(403);
    expect((await aporte(general, 'scope-rec-002')).status).toBe(200);

    const list = await get('/movements?pending=true');
    const fromGeneral = (list.rows as Any[]).filter((r) => r.actor === 'prestamo.general');
    expect(fromGeneral.map((r) => r.action).sort()).toEqual(['loan.disburse', 'loan.request', 'receipt.create']);
    expect(fromGeneral.every((r) => r.areas.includes('Préstamo General') && !r.own)).toBe(true);
    const approval = (list.rows as Any[]).find((r) => r.action === 'loan.approve' && r.reference === loan.number)!;
    expect(approval.own).toBe(true);
    expect((await post(h, t, '/movements/review', { audit_ids: [approval.audit_id] })).status).toBe(403); // nadie revisa lo propio
    expect((await post(h, t, '/movements/review', { audit_ids: fromGeneral.map((r) => r.audit_id), note: 'Cotejado con los comprobantes' })).status).toBe(200);
    expect((await post(h, t, '/movements/review', { audit_ids: [fromGeneral[0]!.audit_id] })).body.code).toBe('ALREADY_REVIEWED');
    const after = await get('/movements?pending=true');
    expect((after.rows as Any[]).some((r) => r.actor === 'prestamo.general')).toBe(false);
    expect(after.pending).toBe(list.pending - 3);
    const reviewed = (await get('/movements') as Any).rows.find((r: Any) => r.audit_id === fromGeneral[0]!.audit_id);
    expect(reviewed.reviewed).toMatchObject({ by: 'admincoopasaportes', note: 'Cotejado con los comprobantes' });
    expect((await h.call(spin, 'GET', '/movements')).status).toBe(403);
    expect(((await get('/movements?area=general')).rows as Any[]).every((r) => r.products.includes())).toBe(true);

    // Los movimientos del administrador general los revisa otra persona (Consulta).
    await post(h, t, '/users', { username: 'vigilancia', display_name: 'Junta de Vigilancia', role: 'CONSULTA', password: PASS });
    const junta = await changedLogin(h, 'vigilancia', PASS, 'Definitiva2026y');
    expect((await post(h, junta, '/movements/review', { audit_ids: [approval.audit_id] })).status).toBe(200);
  });

  it('el alcance es solo para personal y el administrador no cambia el suyo', async () => {
    const { h, t, members } = await ctx();
    const socio = members.find((x) => x.status === 'ACTIVO')!;
    const bad = await post(h, t, '/users', { username: 'socio.scope', display_name: 'Socio', role: 'SOCIO', member_id: socio.id, product_scope: ['NORMAL'], password: PASS });
    expect(bad.body.code).toBe('SOCIO_NO_SCOPE');
    const created = (await post(h, t, '/users', { username: display_name: 'aportaciones', role: 'OPERADOR', product_scope: [], password: PASS })).body.data;
    const widened = await h.call(t, 'PUT', `/users/${created.id}`, { product_scope: [] });
    expect(widened.status).toBe(200);
    expect(widened.body.data.product_scope).toBeUndefined();
    const me = (await h.call(t, 'GET', '/auth/me')).body.data;
    expect((await h.call(t, 'PUT', `/users/${me.id}`, { product_scope: ['NORMAL'] })).status).toBe(403);
  });
});

describe('afiliados, reportes, auditoría y respaldo', () => {
  it('duplicado por documento normalizado es 409 y el cupo máximo se respeta', async () => {
    const { h, t, members } = await ctx();
    const dup = { first_names: 'X', last_names: 'Y', doc_type: 'DNI', doc_number: '0000 0000 00001' };
    const r = await post(h, t, '/members', dup);
    expect(r.status).toBe(409);
    expect(r.body.code).toBe('DUPLICATE_MEMBER');
    await h.call(t, 'PUT', '/settings', { max_active_members: 10 });
    const draft = members.find((x) => x.status === 'BORRADOR')!;
    const act = await post(h, t, `/members/${draft.id}/activate`);
    expect(act.status).toBe(409);
    expect(act.body.code).toBe('MEMBER_QUOTA_EXCEEDED');
  });

  it('generar obligaciones es idempotente por período', async () => {
    const { h, t } = await ctx();
    const a = await post(h, t, '/contributions/generate', { period: '2026-11' });
    expect(a.body.data.created).toBe(45);
    const b = await post(h, t, '/contributions/generate', { period: '2026-11' });
    expect(b.body.data.created).toBe(0);
    expect((await post(h, t, '/contributions/generate', { period: '2026-13' })).status).toBe(422);
  });

  it('dashboard, reportes, bitácora y respaldo (sin hashes de contraseña)', async () => {
    const { h, t, get } = await ctx();
    const dash = await get('/dashboard');
    expect(dash.members.active).toBe(45);
    expect(dash.contributions.expected).toBe('22500.00');
    expect(dash.portfolio.active_loans).toBe(1);
    const port = await get('/reports/portfolio');
    expect(port.rows).toHaveLength(1);
    const cash = await get('/reports/cash');
    expect(cash.accounts.length).toBe(4);
    const contrib = await get('/reports/contributions');
    expect(contrib.totals.expected).toBe('22500.00');
    const audit = (await get('/audit?limit=300')) as Any[];
    expect(audit.length).toBeGreaterThan(10);
    expect(audit.some((a) => a.action === 'loan.disburse')).toBe(true);
    const backup = await h.call(t, 'GET', '/backup/export');
    expect(backup.status).toBe(200);
    const text = JSON.stringify(backup.body);
    expect(text).not.toContain('scrypt$');
    expect(text).toContain('REDACTADO');
    expect(Object.keys(backup.body.data.files)).toContain('config/settings.json');
  });
});

describe('expediente digital del afiliado', () => {
  const PNG = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';

  it('sube, reemplaza, lee y quita foto e imágenes de identidad/RTN; no viajan en el snapshot', async () => {
    const { h, t, members } = await ctx();
    const m = members[0]!;
    const up = await post(h, t, `/members/${m.id}/documents/DNI_FRONT`, { data_url: PNG });
    expect(up.status).toBe(200);
    expect(up.body.data.documents.DNI_FRONT).toMatchObject({ content_type: 'image/png', uploaded_by: 'admincoopasaportes' });
    expect((await post(h, t, `/members/${m.id}/documents/PHOTO`, { data_url: PNG })).status).toBe(200);
    expect((await post(h, t, `/members/${m.id}/documents/PHOTO`, { data_url: PNG })).status).toBe(200);

    const read = await h.call(t, 'GET', `/members/${m.id}/documents/DNI_FRONT`);
    expect(read.status).toBe(200);
    expect(read.body.data.data_url).toBe(PNG);
    expect((await h.call(t, 'GET', `/members/${m.id}/documents/RTN`)).status).toBe(404);
    expect((await h.files()).files.has(`documents/members/${m.id}/DNI_FRONT.txt`)).toBe(false);

    // Carpeta "expediente" del socio, aparte de los comprobantes de pago.
    const pngPath = up.body.data.documents.DNI_FRONT.path as string;
    expect(pngPath).toMatch(/^documents\/socios\/[a-z0-9_]+\/expediente\/[a-z0-9_]+_dni_frente\.png$/);
    expect(await h.blob(pngPath)).toBe(PNG);

    // Reemplazo con otro formato: queda solo el archivo nuevo.
    const JPG = `data:image/jpeg;base64,${Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10]).toString('base64')}`;
    const rep = await post(h, t, `/members/${m.id}/documents/DNI_FRONT`, { data_url: JPG });
    const jpgPath = rep.body.data.documents.DNI_FRONT.path as string;
    expect(jpgPath).toBe(pngPath.replace(/\.png$/, '.jpg'));
    expect(await h.blob(pngPath)).toBeNull();
    expect((await h.call(t, 'GET', `/members/${m.id}/documents/DNI_FRONT`)).body.data.data_url).toBe(JPG);

    const del = await h.call(t, 'DELETE', `/members/${m.id}/documents/DNI_FRONT`);
    expect(del.status).toBe(200);
    expect(del.body.data.documents.DNI_FRONT).toBeUndefined();
    expect((await h.call(t, 'GET', `/members/${m.id}/documents/DNI_FRONT`)).status).toBe(404);
    expect(await h.blob(jpgPath)).toBeNull();

    const audit = ((await h.call(t, 'GET', '/audit')).body.data as Any[]).map((a) => a.action);
    expect(audit).toEqual(expect.arrayContaining(['member.document.upload', 'member.document.replace', 'member.document.delete']));
  });

  it('rechaza contenido que no es imagen, tipos no admitidos y documentos desconocidos', async () => {
    const { h, t, members } = await ctx();
    const m = members[0]!;
    const fake = `data:image/png;base64,${Buffer.from('no soy una imagen').toString('base64')}`;
    expect((await post(h, t, `/members/${m.id}/documents/PHOTO`, { data_url: fake })).body.code).toBe('INVALID_IMAGE');
    expect((await post(h, t, `/members/${m.id}/documents/PHOTO`, { data_url: 'data:application/pdf;base64,JVBERi0=' })).status).toBe(400);
    expect((await post(h, t, `/members/${m.id}/documents/PASAPORTE`, { data_url: PNG })).status).toBe(400);
  });
});
