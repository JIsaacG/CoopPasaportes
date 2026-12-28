/**
 * Pagos reportados desde el portal del socio (decisión del 11-nov-2026): el socio sube el comprobante, el pago queda pendiente
 * de verificación sin mover saldos, y la cuenta del personal que opera ese producto (o gerencia) lo aprueba o lo rechaza.
 * El comprobante espera en documents/pendientes_de_verificacion/ y al decidirse pasa a la carpeta oficial o a pagos_rechazados.
 * Datos ficticios de la siembra. Corre sobre documentos y, con TEST_STORE=postgres, sobre PostgreSQL (RLS y disparadores reales).
 */
import { describe, expect, it } from 'vitest';
import { DEMO_PROOF } from './seed/seed.js';
import { makeHarness, type Harness } from './testkit.js';

type Any = Record<string, any>;
const post = (h: Harness, t: string, url: string, body: unknown = {}) => h.call(t, 'POST', url, body);
let seq = 0;
const key = () => `prueba-reporte-${++seq}-${Date.now()}`;

/** Crea una cuenta desde la administración y entra con ella (cambiando la contraseña inicial). */
async function account(h: Harness, admin: string, body: Any): Promise<string> {
  const r = await post(h, admin, '/users', { display_name: 'Cuenta de prueba', password: 'Inicial2026x', ...body });
  expect(r.status, JSON.stringify(r.body)).toBe(200);
  const first = await h.login(body.username, 'Inicial2026x');
  const changed = await post(h, first, '/auth/change-password', { current_password: 'Inicial2026x', new_password: 'Definitiva2026y' });
  expect(changed.status).toBe(200);
  return (changed.body.data.token as string | undefined) ?? first;
}

async function setup() {
  const h = await makeHarness();
  const admin = await h.login();
  const loans = (await h.call(admin, 'GET', '/loans')).body.data as Any[];
  const loan = loans.find((l) => l.status === 'DESEMBOLSADO')!;
  const socio = await account(h, admin, { username: 'socio.portal@correo.hn', role: 'SOCIO', member_id: loan.member_id });
  const accounts = (await h.call(admin, 'GET', '/accounts')).body.data as Any[];
  const acc = (code: string) => accounts.find((a) => a.code === code)!;
  return { h, admin, loan, socio, acc };
}

const cuota = (loanId: string, extra: Any = {}) => ({
  kind: 'CUOTA', loan_id: loanId, amount: '500.00', deposit_date: '2026-10-15', reference: 'TRX-PORTAL-1', proof_data_url: DEMO_PROOF, idempotency_key: key(), ...extra});

describe('pagos reportados desde el portal del socio', () => {
  it('el socio reporta una cuota con su comprobante: queda pendiente, en la carpeta de pendientes y sin mover saldos', async () => {
    const { h, admin, loan, socio } = await setup();
    const before = (await h.call(socio, 'GET', `/me/loans/${loan.id}`)).body.data as Any;
    const receiptsBefore = ((await h.call(admin, 'GET', '/receipts')).body.data as Any[]).length;

    const r = await post(h, socio, '/me/payment-reports', cuota(loan.id));
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    const rep = r.body.data as Any;
    expect(rep).toMatchObject({ status: 'PENDIENTE', kind: 'CUOTA', amount: '500.00', loan_number: loan.number, area: 'PRESTAMO_GENERAL', folio: null });
    expect(rep.proof.path).toMatch(/^documents\/pendientes_de_verificacion\/[a-z0-9_]+\/[a-z0-9_-]+_pago_reportado_[0-9a-f]{8}\.png$/);
    expect(await h.blob(rep.proof.path)).toBe(DEMO_PROOF);

    // Nada se mueve: ni el préstamo, ni los recibos.
    const after = (await h.call(socio, 'GET', `/me/loans/${loan.id}`)).body.data as Any;
    expect(after.outstanding).toBe(before.outstanding);
    expect(((await h.call(admin, 'GET', '/receipts')).body.data as Any[]).length).toBe(receiptsBefore);

    expect(((await h.call(socio, 'GET', '/me/payment-reports')).body.data as Any[]).map((x) => x.id)).toEqual([rep.id]);
    const proof = await h.call(socio, 'GET', `/me/payment-reports/${rep.id}/proof`);
    expect(proof.body.data.data_url).toBe(DEMO_PROOF);
    // El mismo pago dos veces no.
    expect((await post(h, socio, '/me/payment-reports', cuota(loan.id))).body.code).toBe('DUPLICATE_REPORT');
    // Gerencia (sin alcance) lo ve en su bandeja.
    expect(((await h.call(admin, 'GET', '/payment-reports')).body.data as Any[]).map((x) => x.id)).toEqual([rep.id]);
  });

  it('cada cuenta ve y verifica solo los pagos de su producto', async () => {
    const { h, admin, loan, socio } = await setup();
    const rep = (await post(h, socio, '/me/payment-reports', cuota(loan.id))).body.data as Any;
    const spinOff = await account(h, admin, { username: 'cuenta.spinoff', role: 'OPERADOR', product_scope: [] });
    const general = await account(h, admin, { username: 'cuenta.general', role: 'OPERADOR', product_scope: ['NORMAL'] });
    expect((await h.call(spinOff, 'GET', '/payment-reports')).body.data).toEqual([]);
    expect((await h.call(spinOff, 'GET', `/payment-reports/${rep.id}/proof`)).status).toBe(404);
    expect((await post(h, spinOff, `/payment-reports/${rep.id}/decide`, { decision: 'RECHAZAR', reason: 'No es de mi producto' })).status).toBe(404);
    expect(((await h.call(general, 'GET', '/payment-reports')).body.data as Any[]).map((x) => x.id)).toEqual([rep.id]);
  });

  it('Créditos ve solo cuotas y abonos; Ahorro, solo aportaciones y aportaciones (bandejas y contadores separados)', async () => {
    const { h, admin, loan, socio } = await setup();
    const cuo = (await post(h, socio, '/me/payment-reports', cuota(loan.id))).body.data as Any;
    const apo = await post(h, socio, '/me/payment-reports', { kind: 'APORTACION', amount: '500.00', deposit_date: '2026-10-10', proof_data_url: DEMO_PROOF, idempotency_key: key() });
    expect(apo.status, JSON.stringify(apo.body)).toBe(200);
    const ids = async (q: string) => ((await h.call(admin, 'GET', `/payment-reports${q}`)).body.data as Any[]).map((x) => x.id);
    expect(await ids('?group=CREDITO')).toEqual([cuo.id]);
    expect(await ids('?group=AHORRO')).toEqual([apo.body.data.id]);
    expect((await ids('')).sort()).toEqual([cuo.id, apo.body.data.id].sort());
    expect((await h.call(admin, 'GET', '/payment-reports?group=OTRO')).status).toBe(400);
    const dash = (await h.call(admin, 'GET', '/dashboard')).body.data as Any;
    expect(dash.payment_reports_pending).toBe(2);
    expect(dash.payment_reports_pending_by).toEqual({ CREDITO: 1, AHORRO: 1 });
  });

  it('aprobar registra el recibo con el comprobante, lo pasa a la carpeta oficial del producto y el socio ve el folio', async () => {
    const { h, admin, loan, socio, acc } = await setup();
    const rep = (await post(h, socio, '/me/payment-reports', cuota(loan.id))).body.data as Any;
    const before = (await h.call(socio, 'GET', `/me/loans/${loan.id}`)).body.data as Any;
    const decide = (body: Any) => post(h, admin, `/payment-reports/${rep.id}/decide`, body);

    // Sin la cuenta fija del producto no se aprueba.
    expect((await decide({ decision: 'APROBAR' })).body.code).toBe('PORTAL_ACCOUNT_MISSING');
    const s = await h.call(admin, 'PUT', '/settings', { portal_accounts: { PRESTAMO_GENERAL: acc('NORMAL').id, general: acc().id, AHORRO_aportaciones: acc().id } });
    expect(s.status, JSON.stringify(s.body)).toBe(200);
    const balance = acc('NORMAL').balance as string;

    // Corregir el monto exige el motivo.
    expect((await decide({ decision: 'APROBAR', amount: '450.00' })).body.code).toBe('CORRECTION_REASON_REQUIRED');
    const ok = await decide({ decision: 'APROBAR', amount: '450.00', reason: 'El comprobante dice 450' });
    expect(ok.status, JSON.stringify(ok.body)).toBe(200);
    const done = ok.body.data as Any;
    expect(done).toMatchObject({ status: 'APROBADO', receipt_total: '450.00', receipt_date: '2026-10-15' });
    expect(done.folio).toMatch(/^REC-\d{4}-\d{6}$/);
    expect(done.decision.path).toMatch(/^documents\/socios\/[a-z0-9_]+\/prestamos\/general\/[a-z0-9_]+\/.+\.png$/);

    // El recibo lleva el comprobante en la carpeta oficial; la carpeta de pendientes queda vacía.
    const receipt = (await h.call(admin, 'GET', `/receipts/${done.decision.receipt_id}`)).body.data as Any;
    expect(receipt.proof).toMatchObject({ path: done.decision.path, uploaded_by: 'socio.portal@correo.hn' });
    expect(receipt.account_id).toBe(acc('NORMAL').id);
    expect(await h.blob(done.decision.path)).toBe(DEMO_PROOF);
    expect(await h.blob(rep.proof.path)).toBeNull();
    expect((await h.call(admin, 'GET', `/receipts/${receipt.id}/proof`)).body.data.data_url).toBe(DEMO_PROOF);

    // El pago ya cuenta: baja la deuda y sube la cuenta del producto.
    const after = (await h.call(socio, 'GET', `/me/loans/${loan.id}`)).body.data as Any;
    expect(Number(after.outstanding)).toBeLessThan(Number(before.outstanding));
    const accAfter = ((await h.call(admin, 'GET', '/accounts')).body.data as Any[]).find((a) => a.code === 'NORMAL')!;
    expect(Number(accAfter.balance) - Number(balance)).toBeCloseTo(450, 2);

    const mine = ((await h.call(socio, 'GET', '/me/payment-reports')).body.data as Any[])[0]!;
    expect(mine).toMatchObject({ status: 'APROBADO', folio: done.folio, decided_by_name: null });
    expect(mine.decision.reason).toBe('El comprobante dice 450');
    // Su comprobante lo sigue viendo, ahora desde la carpeta oficial.
    expect((await h.call(socio, 'GET', `/me/payment-reports/${rep.id}/proof`)).body.data.data_url).toBe(DEMO_PROOF);
    expect((await decide({ decision: 'RECHAZAR', reason: 'Otra vez' })).body.code).toBe('ALREADY_DECIDED');
    expect((await h.call(admin, 'GET', '/payment-reports')).body.data).toEqual([]);

    // El socio ve su recibo para imprimir su copia (sin la cuenta de caja ni el nombre de quien aprobó); el del personal no.
    const mio = await h.call(socio, 'GET', `/me/receipts/${done.decision.receipt_id}/document`);
    expect(mio.status, JSON.stringify(mio.body)).toBe(200);
    expect(mio.body.data).toMatchObject({ receipt: { folio: done.folio, total: '450.00' }, account: null, cashier: 'coopasaportes', prints: [], historical: false });
    expect(mio.body.data.rows[0]).toMatchObject({ kind: 'LOAN', amount: '450.00', loan: { number: loan.number } });
    expect((await h.call(socio, 'GET', `/receipts/${done.decision.receipt_id}/document`)).status).toBe(403);
    expect((await h.call(socio, 'POST', `/receipts/${done.decision.receipt_id}/print`, {})).status).toBe(403);
    // Un recibo que no salió de un pago reportado suyo (otro socio, o uno de caja) se responde como inexistente.
    const otro = ((await h.call(admin, 'GET', '/receipts')).body.data as Any[]).find((x) => x.id !== done.decision.receipt_id)!;
    expect((await h.call(socio, 'GET', `/me/receipts/${otro.id}/document`)).status).toBe(404);
    expect((await h.call(admin, 'GET', `/me/receipts/${done.decision.receipt_id}/document`)).status).toBe(403);

    if (h.owner) {
      // En la base, la decisión guarda dónde quedó el archivo y su huella coincide con la del reporte y la del recibo.
      const [row] = await h.owner.query<Any>(`SELECT d.status, d.object_key = f.object_key AS misma_ruta, d.sha256 = p.sha256 AND f.sha256 = p.sha256 AS misma_huella
        FROM coopasaportes.payment_report_decision d JOIN coopasaportes.payment_report p ON p.id = d.report_id JOIN coopasaportes.receipt_proof f ON f.receipt_id = d.receipt_id`);
      expect(row).toEqual({ status: 'APROBADO', misma_ruta: true, misma_huella: true });
    }
  });

  it('los movimientos de la cuenta traen el recibo, el afiliado y quién subió el comprobante (el socio desde su portal o el personal)', async () => {
    const { h, admin, loan, socio, acc } = await setup();
    const normal = acc('NORMAL').id as string;
    expect((await h.call(admin, 'PUT', '/settings', { portal_accounts: { PRESTAMO_GENERAL: normal, general: acc().id, AHORRO_aportaciones: acc().id } })).status).toBe(200);
    const rep = (await post(h, socio, '/me/payment-reports', cuota(loan.id))).body.data as Any;
    const ok = await post(h, admin, `/payment-reports/${rep.id}/decide`, { decision: 'APROBAR' });
    expect(ok.status, JSON.stringify(ok.body)).toBe(200);
    // Un cobro que registra el personal en la misma cuenta, un día después.
    const direct = await post(h, admin, '/receipts', { member_id: loan.member_id, business_date: '2026-10-16', account_id: normal, method: 'EFECTIVO', proof_data_url: DEMO_PROOF, lines: [{ type: 'LOAN', loan_id: loan.id, amount: '100.00' }], idempotency_key: key() });
    expect(direct.status, JSON.stringify(direct.body)).toBe(200);

    const res = await h.call(admin, 'GET', `/accounts/${normal}/movements`);
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    const mv = res.body.data.movements as Any[];
    // Del más reciente al más antiguo.
    const dates = mv.map((m) => m.date as string);
    expect(dates).toEqual([...dates].sort().reverse());
    const portal = mv.find((m) => m.receipt?.folio === ok.body.data.folio)!;
    expect(portal).toMatchObject({ source: 'RECIBO', date: '2026-10-15', amount_in: '500.00', amount_out: '0.00',
      member: { id: loan.member_id, kind: 'SOCIO' }, proof_uploaded: { by_member: true }, receipt: { has_proof: true, proof_pending: false, reversed: false } });
    expect(portal.member.name).toBeTruthy();
    const staff = mv.find((m) => m.receipt?.id === direct.body.data.id)!;
    expect(staff).toMatchObject({ date: '2026-10-16', amount_in: '100.00', proof_uploaded: { by_member: false } });
    expect(staff.proof_uploaded.name).toBe(staff.registered_by);
    expect(mv.indexOf(staff)).toBeLessThan(mv.indexOf(portal));
    // El comprobante se abre desde el recibo del movimiento.
    expect((await h.call(admin, 'GET', `/receipts/${portal.receipt.id}/proof`)).body.data.data_url).toBe(DEMO_PROOF);

    // Al anular el cobro aparece su reverso como salida, ligado al mismo recibo.
    expect((await post(h, admin, `/receipts/${direct.body.data.id}/reverse`, { reason: 'Prueba de reverso' })).status).toBe(200);
    const again = (await h.call(admin, 'GET', `/accounts/${normal}/movements`)).body.data.movements as Any[];
    expect(again.find((m) => m.source === 'RECIBO' && m.receipt?.id === direct.body.data.id)?.receipt.reversed).toBe(true);
    expect(again.find((m) => m.source === 'REVERSO_RECIBO' && m.receipt?.id === direct.body.data.id)).toMatchObject({ amount_out: '100.00', member: { id: loan.member_id } });

    // Solo con permiso de caja y bancos; la cuenta tiene que existir.
    expect((await h.call(socio, 'GET', `/accounts/${normal}/movements`)).status).toBe(403);
    expect((await h.call(admin, 'GET', '/accounts/no-existe/movements')).status).toBe(404);
  });

  it('rechazar exige motivo, pasa el comprobante a pagos_rechazados y el socio ve el motivo', async () => {
    const { h, admin, socio } = await setup();
    const r = await post(h, socio, '/me/payment-reports', { kind: 'APORTACION', amount: '500.00', deposit_date: '2026-10-10', proof_data_url: DEMO_PROOF, idempotency_key: key() });
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    const rep = r.body.data as Any;
    expect(rep).toMatchObject({ product_code: 'NORMAL', area: 'PRESTAMO_GENERAL' });
    expect((await post(h, admin, `/payment-reports/${rep.id}/decide`, { decision: 'RECHAZAR', reason: '' })).status).toBe(400);
    const no = await post(h, admin, `/payment-reports/${rep.id}/decide`, { decision: 'RECHAZAR', reason: 'El depósito no aparece en el banco' });
    expect(no.status, JSON.stringify(no.body)).toBe(200);
    expect(no.body.data.decision.path).toMatch(/^documents\/socios\/[a-z0-9_]+\/pagos_rechazados\/.+\.png$/);
    expect(await h.blob(no.body.data.decision.path)).toBe(DEMO_PROOF);
    expect(await h.blob(rep.proof.path)).toBeNull();
    const mine = ((await h.call(socio, 'GET', '/me/payment-reports')).body.data as Any[])[0]!;
    expect(mine).toMatchObject({ status: 'RECHAZADO', folio: null });
    expect(mine.decision.reason).toBe('El depósito no aparece en el banco');
  });

  it('el socio no verifica, el personal no reporta y nadie reporta por otro ni con fecha futura', async () => {
    const { h, admin, loan, socio } = await setup();
    const rep = (await post(h, socio, '/me/payment-reports', cuota(loan.id))).body.data as Any;
    expect((await post(h, socio, `/payment-reports/${rep.id}/decide`, { decision: 'APROBAR' })).status).toBe(403);
    expect((await h.call(socio, 'GET', '/payment-reports')).status).toBe(403);
    expect((await post(h, admin, '/me/payment-reports', cuota(loan.id))).status).toBe(403);
    // Un préstamo ajeno se responde como inexistente.
    const loans = (await h.call(admin, 'GET', '/loans')).body.data as Any[];
    const other = loans.find((l) => l.member_id !== loan.member_id)!;
    expect((await post(h, socio, '/me/payment-reports', cuota(other.id, { amount: '100.00' }))).status).toBe(404);
    expect((await post(h, socio, '/me/payment-reports', cuota(loan.id, { deposit_date: '2027-01-01' }))).body.code).toBe('FUTURE_DATE');
    expect((await post(h, socio, '/me/payment-reports', { ...cuota(loan.id), kind: 'ABONO', loan_id: undefined })).body.code).toBe('LOAN_REQUIRED');
    // Otro socio no ve el reporte ni su comprobante.
    const members = (await h.call(admin, 'GET', '/members')).body.data as Any[];
    const otro = await account(h, admin, { username: 'otro.socio', role: 'SOCIO', member_id: members.find((m) => m.id !== loan.member_id && m.status === 'ACTIVO')!.id });
    expect((await h.call(otro, 'GET', '/me/payment-reports')).body.data).toEqual([]);
    expect((await h.call(otro, 'GET', `/me/payment-reports/${rep.id}/proof`)).status).toBe(404);
  });
});
