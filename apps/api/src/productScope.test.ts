/**
 * Lo que consulta el administrador de un producto (decisión del 19-nov-2026): solo sus préstamos, los recibos que tocan su
 * producto, las cuentas de caja de su área y sus reportes; lo que es de toda la cooperativa (libro diario, cierres, informe
 * anual) no. Activa afiliados nuevos, pero suspender, retirar o reactivar sigue siendo de gerencia.
 * Datos ficticios de la siembra. Corre sobre documentos y, con TEST_STORE=postgres, sobre PostgreSQL.
 */
import { describe, expect, it } from 'vitest';
import { makeHarness, type Harness } from './testkit.js';

type Any = Record<string, any>;
const post = (h: Harness, t: string, url: string, body: unknown = {}) => h.call(t, 'POST', url, body);

async function account(h: Harness, admin: string, body: Any): Promise<string> {
  const r = await post(h, admin, '/users', { display_name: 'Cuenta de prueba', password: 'Inicial2026x', ...body });
  expect(r.status, JSON.stringify(r.body)).toBe(200);
  const first = await h.login(body.username, 'Inicial2026x');
  const changed = await post(h, first, '/auth/change-password', { current_password: 'Inicial2026x', new_password: 'Definitiva2026y' });
  expect(changed.status).toBe(200);
  return (changed.body.data.token as string | undefined) ?? first;
}

async function setup() {
  const h = await makeHarness({ mailer: null });
  const admin = await h.login();
  const accounts = (await h.call(admin, 'GET', '/accounts')).body.data as Any[];
  const acc = (code: string) => accounts.find((a) => a.code === code)!;
  // Cada área con su cuenta (Configuración general › cuentas de cada producto).
  const set = await h.call(admin, 'PUT', '/settings', { portal_accounts: { PRESTAMO_GENERAL: acc('NORMAL').id, general: acc().id, AHORRO_aportaciones: acc().id } });
  expect(set.status, JSON.stringify(set.body)).toBe(200);
  const general = await account(h, admin, { username: 'consulta.general', role: 'OPERADOR', product_scope: ['NORMAL'] });
  const spinOff = await account(h, admin, { username: 'consulta.spinoff', role: 'OPERADOR', product_scope: [] });
  const loans = (await h.call(admin, 'GET', '/loans')).body.data as Any[];
  const loan = loans.find((l) => l.status === 'DESEMBOLSADO' && l.product_code === 'NORMAL')!;
  const receipts = (await h.call(admin, 'GET', '/receipts')).body.data as Any[];
  return { h, admin, general, spinOff, acc, loans, loan, receipts };
}

describe('lo que consulta el administrador de un producto', () => {
  it('préstamos: solo los de su producto; los de otro se responden como inexistentes', async () => {
    const { h, general, spinOff, loans, loan } = await setup();
    expect(((await h.call(general, 'GET', '/loans')).body.data as Any[]).length).toBe(loans.filter((l) => l.product_code === 'NORMAL' || l.product_code === ).length);
    expect((await h.call(spinOff, 'GET', '/loans')).body.data).toEqual([]);
    for (const url of [`/loans/${loan.id}`, `/loans/${loan.id}/payoff`, `/loans/${loan.id}/seal`]) {
      expect((await h.call(spinOff, 'GET', url)).status, url).toBe(404);
      expect((await h.call(general, 'GET', url)).status, url).toBe(200);
    }
    // Un documento de otro producto no se verifica desde General.
    const seal = (await h.call(general, 'GET', `/loans/${loan.id}/seal`)).body.data as Any;
    expect((await h.call(general, 'GET', `/documents/verify?code=${encodeURIComponent(seal.code)}`)).body.data.valid).toBe(true);
    expect((await h.call(spinOff, 'GET', `/documents/verify?code=${encodeURIComponent(seal.code)}`)).body.data.valid).toBe(false);
  });

  it('recibos: los que tocan su producto (cuotas de sus préstamos y, en la Cuenta General, las aportaciones)', async () => {
    const { h, general, spinOff, receipts } = await setup();
    expect(receipts.length).toBeGreaterThan(0);
    expect(((await h.call(general, 'GET', '/receipts')).body.data as Any[]).length).toBe(receipts.length);
    expect((await h.call(spinOff, 'GET', '/receipts')).body.data).toEqual([]);
    const one = receipts[0]!;
    for (const url of [`/receipts/${one.id}`, `/receipts/${one.id}/document`]) expect((await h.call(spinOff, 'GET', url)).status, url).toBe(404);
    expect((await post(h, spinOff, `/receipts/${one.id}/print`)).status).toBe(404);
    expect((await h.call(general, 'GET', `/receipts/${one.id}/document`)).status).toBe(200);
  });

  it('caja: solo las cuentas de su área; libro diario, cierres e informe anual son de gerencia', async () => {
    const { h, admin, general, spinOff, acc } = await setup();
    expect(((await h.call(spinOff, 'GET', '/accounts')).body.data as Any[]).map((a) => a.code)).toEqual([]);
    expect(((await h.call(general, 'GET', '/accounts')).body.data as Any[]).map((a) => a.code)).toEqual(['NORMAL']);
    expect((await h.call(admin, 'GET', '/accounts')).body.data.length).toBe(4);
    expect((await h.call(spinOff, 'GET', `/accounts/${acc('NORMAL').id}/movements`)).status).toBe(404);
    expect((await h.call(spinOff, 'GET', `/accounts/${acc().id}/movements`)).status).toBe(200);
    expect(((await h.call(spinOff, 'GET', '/funds')).body.data.accounts as Any[]).map((a) => a.code)).toEqual([]);
    expect(((await h.call(spinOff, 'GET', '/reports/cash')).body.data.accounts as Any[]).map((a) => a.code)).toEqual([]);
    const dash = (await h.call(spinOff, 'GET', '/dashboard')).body.data as Any;
    expect(dash.treasury.accounts.map((a: Any) => a.code)).toEqual([]);
    expect(dash.savings).toMatchObject({ regular: '0.00', aportaciones: '0.00', accounts: 0 });
    expect((await h.call(spinOff, 'GET', '/reports/portfolio')).body.data.rows).toEqual([]);
    expect((await h.call(spinOff, 'GET', '/reports/contributions')).status).toBe(403);
    for (const url of ['/journal', '/closings', '/reports/annual?year=2026', '/reports/evolution']) {
      const r = await h.call(general, 'GET', url);
      expect(r.status, url).toBe(403);
      expect(r.body.message, url).toContain('toda la cooperativa');
      expect((await h.call(admin, 'GET', url)).status, url).toBe(200);
    }
  });
});

describe('activación de afiliados por el administrador de un producto', () => {
  it('activa un expediente nuevo; suspender o reactivar lo hace gerencia', async () => {
    const { h, admin, general } = await setup();
    const members = (await h.call(admin, 'GET', '/members')).body.data as Any[];
    const draft = members.find((m) => m.status === 'BORRADOR')!;
    const suspended = members.find((m) => m.status === 'SUSPENDIDO')!;
    const active = members.find((m) => m.status === 'ACTIVO')!;
    const ok = await post(h, general, `/members/${draft.id}/activate`);
    expect(ok.status, JSON.stringify(ok.body)).toBe(200);
    expect(ok.body.data.status).toBe('ACTIVO');
    const again = await post(h, general, `/members/${suspended.id}/activate`);
    expect(again.status).toBe(403);
    expect(again.body.message).toContain('gerencia');
    expect((await post(h, general, `/members/${active.id}/status`, { status: 'SUSPENDIDO', reason: 'Prueba' })).status).toBe(403);
    // Gerencia sí.
    expect((await post(h, admin, `/members/${suspended.id}/activate`)).status).toBe(200);
  });
});
