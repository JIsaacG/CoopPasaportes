/**
 * Peticiones de préstamo desde el portal del socio (decisión del 19-nov-2026): el socio pide, la administración del producto la
 * registra como solicitud a nombre del socio (y así la puede aprobar ella misma) o la rechaza con un motivo que el socio ve.
 * Datos ficticios de la siembra. Corre sobre documentos y, con TEST_STORE=postgres, sobre PostgreSQL (RLS y disparadores reales).
 */
import { describe, expect, it } from 'vitest';
import { makeHarness, type Harness } from './testkit.js';

type Any = Record<string, any>;
const post = (h: Harness, t: string, url: string, body: unknown = {}) => h.call(t, 'POST', url, body);
let seq = 0;
const key = () => `prueba-peticion-${++seq}-${Date.now()}`;
const TODAY = '2026-10-16';

/** Crea una cuenta desde la administración y entra con ella (cambiando la contraseña inicial). */
async function account(h: Harness, admin: string, body: Any): Promise<{ token: string; id: string }> {
  const r = await post(h, admin, '/users', { display_name: 'Cuenta de prueba', password: 'Inicial2026x', ...body });
  expect(r.status, JSON.stringify(r.body)).toBe(200);
  const first = await h.login(body.username, 'Inicial2026x');
  const changed = await post(h, first, '/auth/change-password', { current_password: 'Inicial2026x', new_password: 'Definitiva2026y' });
  expect(changed.status).toBe(200);
  return { token: (changed.body.data.token as string | undefined) ?? first, id: r.body.data.id as string };
}

async function setup() {
  const h = await makeHarness({ mailer: null });
  const admin = await h.login();
  const products = (await h.call(admin, 'GET', '/products')).body.data as Any[];
  const product = (code: string) => products.find((p) => p.product_code === code && p.status === 'ACTIVE')!;
  // Un socio activo sin préstamos.
  const members = (await h.call(admin, 'GET', '/members')).body.data as Any[];
  const member = members.find((m) => m.code === 'AF-0004')!;
  const otro = members.find((m) => m.code === 'AF-0005')!;
  const socio = await account(h, admin, { username: 'socio.pide@correo.hn', role: 'SOCIO', member_id: member.id });
  const general = await account(h, admin, { username: 'admin.general', role: 'OPERADOR', product_scope: ['NORMAL'] });
  const spinOff = await account(h, admin, { username: 'admin.spinoff', role: 'OPERADOR', product_scope: [] });
  return { h, admin, product, member, otro, socio, general, spinOff };
}

const pide = (productId: string, extra: Any = {}) => ({ product_id: productId, amount: '8000.00', installments: 12, purpose: 'Arreglar el techo', note: 'Lo necesito en noviembre', idempotency_key: key(), ...extra });
const registra = (productId: string, memberId: string, requestId: string, extra: Any = {}) => ({
  product_id: productId, member_id: memberId, principal: '8000.00', installments: 12, disbursement_date: TODAY, purpose: 'Arreglar el techo', loan_request_id: requestId, idempotency_key: key(), ...extra});

describe('peticiones de préstamo desde el portal del socio', () => {
  it('el socio ve los préstamos que puede pedir, simula la cuota y pide; la petición queda pendiente sin crear un préstamo', async () => {
    const { h, product, socio } = await setup();
    const offered = (await h.call(socio.token, 'GET', '/me/loan-products')).body.data as Any[];
    expect(offered.map((p) => p.product_code).sort()).toEqual(['NORMAL']);
    const sim = await post(h, socio.token, '/me/loan-requests/simulate', { product_id: product('NORMAL').id, amount: '8000.00', installments: 12 });
    expect(sim.status, JSON.stringify(sim.body)).toBe(200);
    expect(sim.body.data.rows).toHaveLength(12);

    const r = await post(h, socio.token, '/me/loan-requests', pide(product('NORMAL').id));
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    expect(r.body.data).toMatchObject({ status: 'PENDIENTE', product_code: 'NORMAL', amount: '8000.00', installments: 12, area: 'PRESTAMO_GENERAL', loan_number: null, decided_by_name: null });
    expect(((await h.call(socio.token, 'GET', '/me/loan-requests')).body.data as Any[]).map((x) => x.id)).toEqual([r.body.data.id]);
    // No es un préstamo: el socio no tiene solicitudes.
    expect(((await h.call(socio.token, 'GET', '/me/account')).body.data.loans as Any[])).toEqual([]);
    // Una petición abierta por producto.
    expect((await post(h, socio.token, '/me/loan-requests', pide(product('NORMAL').id))).body.code).toBe('DUPLICATE_REQUEST');
  });

  it('las reglas del producto y de la garantía se aplican al pedir', async () => {
    const { h, product, socio } = await setup();
    // Fuera del plazo del producto (3 a 24 meses).
    expect((await post(h, socio.token, '/me/loan-requests', pide(product('NORMAL').id, { installments: 60 }))).status).toBe(422);
    // Garantía del 5 %: con L 1,500 de aportaciones no alcanza para L 50,000.
    const big = await post(h, socio.token, '/me/loan-requests', pide(product('NORMAL').id, { amount: '50000.00' }));
    expect(big.body.code).toBe('INSUFFICIENT_GUARANTEE');
    // Solo el socio pide desde el portal; el personal no usa esta ruta ni el socio la bandeja del personal.
    expect((await post(h, (await h.login()), '/me/loan-requests', pide(product('NORMAL').id))).status).toBe(403);
    expect((await h.call(socio.token, 'GET', '/loan-requests')).status).toBe(403);
  });

  it('cada administración ve y responde solo las peticiones de su producto', async () => {
    const { h, product, socio, general, spinOff, admin } = await setup();
    const req = (await post(h, socio.token, '/me/loan-requests', pide(product('NORMAL').id))).body.data as Any;
    expect((await h.call(spinOff.token, 'GET', '/loan-requests')).body.data).toEqual([]);
    expect((await h.call(spinOff.token, 'GET', `/loan-requests/${req.id}`)).status).toBe(404);
    expect((await post(h, spinOff.token, `/loan-requests/${req.id}/reject`, { reason: 'No es de mi producto' })).status).toBe(404);
    expect(((await h.call(general.token, 'GET', '/loan-requests')).body.data as Any[]).map((x) => x.id)).toEqual([req.id]);
    expect(((await h.call(admin, 'GET', '/loan-requests')).body.data as Any[]).map((x) => x.id)).toEqual([req.id]);
    // El panel cuenta las peticiones de cada cuenta.
    expect((await h.call(general.token, 'GET', '/dashboard')).body.data.loan_requests_pending).toBe(1);
    expect((await h.call(spinOff.token, 'GET', '/dashboard')).body.data.loan_requests_pending).toBe(0);
  });

  it('la administración del producto la registra a nombre del socio y la aprueba ella misma', async () => {
    const { h, product, member, socio, general } = await setup();
    const req = (await post(h, socio.token, '/me/loan-requests', pide(product('NORMAL').id))).body.data as Any;
    // Registra por menos de lo pedido (el monto puede bajar, nunca subir).
    const loan = await post(h, general.token, '/loans', registra(product('NORMAL').id, member.id, req.id, { principal: '7000.00' }));
    expect(loan.status, JSON.stringify(loan.body)).toBe(200);
    expect(loan.body.data).toMatchObject({ status: 'SOLICITADO', requested_by: socio.id, principal: '7000.00' });
    const after = (await h.call(general.token, 'GET', `/loan-requests/${req.id}`)).body.data as Any;
    expect(after).toMatchObject({ status: 'REGISTRADA', loan_number: loan.body.data.number, loan_status: 'SOLICITADO' });
    expect(after.decision.loan_id).toBe(loan.body.data.id);

    const approved = await post(h, general.token, `/loans/${loan.body.data.id}/approve`);
    expect(approved.status, JSON.stringify(approved.body)).toBe(200);
    expect(approved.body.data.status).toBe('APROBADO');
    // El socio ve su préstamo y su petición registrada (sin el nombre de quien la decidió).
    const mine = (await h.call(socio.token, 'GET', '/me/loan-requests')).body.data as Any[];
    expect(mine[0]).toMatchObject({ status: 'REGISTRADA', loan_number: loan.body.data.number, loan_status: 'APROBADO', decided_by_name: null });
    expect(((await h.call(socio.token, 'GET', '/me/account')).body.data.loans as Any[]).map((l) => l.number)).toEqual([loan.body.data.number]);
    // Una petición se registra una sola vez.
    expect((await post(h, general.token, '/loans', registra(product('NORMAL').id, member.id, req.id, { principal: '1000.00' }))).body.code).toBe('ALREADY_DECIDED');
    // Sin petición, lo que la cuenta registra sigue siendo suyo y no lo aprueba ella.
    const own = await post(h, general.token, '/loans', registra(product('NORMAL').id, member.id, req.id, { loan_request_id: undefined, principal: '1000.00', installments: 3 }));
    expect(own.status, JSON.stringify(own.body)).toBe(200);
    expect(own.body.data.requested_by).toBe(general.id);
    expect((await post(h, general.token, `/loans/${own.body.data.id}/approve`)).status).toBe(403);
  });

  it('la solicitud no puede pasar de lo pedido ni ser de otra persona u otro producto', async () => {
    const { h, product, member, otro, socio, general, admin } = await setup();
    const req = (await post(h, socio.token, '/me/loan-requests', pide(product('NORMAL').id))).body.data as Any;
    expect((await post(h, general.token, '/loans', registra(product('NORMAL').id, member.id, req.id, { principal: '9000.00' }))).body.code).toBe('REQUEST_AMOUNT_EXCEEDED');
    expect((await post(h, general.token, '/loans', registra(product('NORMAL').id, otro.id, req.id))).body.code).toBe('REQUEST_OTHER_MEMBER');
    // Gerencia (sin alcance) puede registrar de otro producto, pero no con esta petición.
    expect((await post(h, admin, '/loans', registra(product().id, member.id, req.id, { principal: '5000.00', installments: 6 }))).body.code).toBe('REQUEST_OTHER_PRODUCT');
    expect((await h.call(general.token, 'GET', `/loan-requests/${req.id}`)).body.data.status).toBe('PENDIENTE');
  });

  it('rechazada, el socio ve el motivo y puede volver a pedir', async () => {
    const { h, product, socio, general } = await setup();
    const req = (await post(h, socio.token, '/me/loan-requests', pide(product('NORMAL').id))).body.data as Any;
    expect((await post(h, general.token, `/loan-requests/${req.id}/reject`, { reason: 'x' })).status).toBe(400);
    const r = await post(h, general.token, `/loan-requests/${req.id}/reject`, { reason: 'Primero debe ponerse al día con sus aportaciones' });
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    expect(r.body.data).toMatchObject({ status: 'RECHAZADA', decided_by_name: 'Cuenta de prueba' });
    const mine = (await h.call(socio.token, 'GET', '/me/loan-requests')).body.data as Any[];
    expect(mine[0]).toMatchObject({ status: 'RECHAZADA', decided_by_name: null });
    expect(mine[0]!.decision.reason).toBe('Primero debe ponerse al día con sus aportaciones');
    expect((await post(h, general.token, `/loan-requests/${req.id}/reject`, { reason: 'Otra vez' })).body.code).toBe('ALREADY_DECIDED');
    expect((await post(h, socio.token, '/me/loan-requests', pide(product('NORMAL').id))).status).toBe(200);
  });
});
