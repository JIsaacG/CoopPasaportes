import { describe, expect, it } from 'vitest';
import { makeHarness, type Harness } from './testkit.js';

type Any = Record<string, any>;

const post = (h: Harness, t: string, url: string, body: unknown = {}) => h.call(t, 'POST', url, body);

/** Crea la cuenta de socio desde la administración y entra con ella (cambiando la contraseña inicial). */
async function socioLogin(h: Harness, admin: string, memberId: string, username = 'socio@correo.hn') {
  const r = await post(h, admin, '/users', { username, display_name: 'Socio de prueba', role: 'SOCIO', member_id: memberId, password: 'Inicial2026x' });
  expect(r.status).toBe(200);
  const first = await h.login(username, 'Inicial2026x');
  const changed = await post(h, first, '/auth/change-password', { current_password: 'Inicial2026x', new_password: 'Definitiva2026y' });
  expect(changed.status).toBe(200);
  // Con sesiones en la base, el cambio cierra las sesiones abiertas y entrega una nueva.
  return { tok: (changed.body.data.token as string | undefined) ?? first, user: r.body.data as Any };
}

describe('portal del socio (solo consulta de su cuenta)', () => {
  it('solo la administración crea la cuenta y debe vincularla a un socio', async () => {
    const h = await makeHarness();
    const admin = await h.login();
    const members = (await h.call(admin, 'GET', '/members')).body.data as Any[];
    expect((await post(h, admin, '/users', { username: 'sin.vinculo', display_name: 'Prueba', role: 'SOCIO', password: 'Inicial2026x' })).body.code).toBe('MEMBER_REQUIRED');
    expect((await post(h, admin, '/users', { username: 'con.extra', display_name: 'Prueba', role: 'SOCIO', member_id: members[0]!.id, extra_permissions: ['members.read'], password: 'Inicial2026x' })).body.code).toBe('SOCIO_NO_EXTRAS');
    const { user } = await socioLogin(h, admin, members[0]!.id);
    expect(user.member_id).toBe(members[0]!.id);
    expect(user.permissions).toEqual(['self.read']);
    // Un socio, una cuenta activa.
    expect((await post(h, admin, '/users', { username: 'otra.cuenta', display_name: 'Prueba', role: 'SOCIO', member_id: members[0]!.id, password: 'Inicial2026x' })).body.code).toBe('MEMBER_ALREADY_LINKED');
    // No hay ruta de registro abierta.
    expect((await h.call(null, 'POST', '/users', { username: 'yo', display_name: 'Yo', role: 'SOCIO', member_id: members[0]!.id, password: 'Inicial2026x' })).status).toBe(401);
  });

  it('el socio ve sus ahorros, aportaciones por mes, préstamo, calendario y alertas; nada de los demás', async () => {
    const h = await makeHarness();
    const admin = await h.login();
    const loans = (await h.call(admin, 'GET', '/loans')).body.data as Any[];
    const mine = loans.find((l) => l.status === 'DESEMBOLSADO')!;
    const other = loans.find((l) => l.member_id !== mine.member_id)!;
    const { tok } = await socioLogin(h, admin, mine.member_id);

    const acc = (await h.call(tok, 'GET', '/me/account')).body.data as Any;
    expect(acc.member.code).toBeTruthy();
    expect(Number(acc.savings.balances.aportes)).toBeGreaterThan(0);
    expect(acc.monthly.length).toBeGreaterThanOrEqual(3);
    expect(acc.monthly.every((m: Any) => /^\d{4}-\d{2}$/.test(m.period))).toBe(true);
    expect(acc.loans.map((l: Any) => l.id)).toEqual([mine.id]);

    const det = (await h.call(tok, 'GET', `/me/loans/${mine.id}`)).body.data as Any;
    expect(det.schedule).toHaveLength(12);
    expect(det.calendar).toHaveLength(12);
    const statuses = det.calendar.map((r: Any) => r.status);
    expect(statuses).toContain('PROXIMA');
    expect(statuses.filter((s: string) => s === 'PROXIMA')).toHaveLength(1);
    // La cuota que venció hace ~15 días no se cubrió con el pago de 600: queda vencida y hay alerta de impago.
    if (statuses.includes('VENCIDA')) expect(acc.alerts.some((a: Any) => a.code === 'LOAN_OVERDUE' && a.loan_id === mine.id)).toBe(true);

    // Nada ajeno: otro préstamo, la lista general, afiliados, reportes ni recibos.
    expect((await h.call(tok, 'GET', `/me/loans/${other.id}`)).status).toBe(404);
    for (const url of ['/loans', `/loans/${mine.id}`, '/members', `/members/${mine.member_id}/savings`, '/dashboard', '/receipts', '/accounts', '/audit', '/users']) {
      expect((await h.call(tok, 'GET', url)).status, url).toBe(403);
    }
    expect((await post(h, tok, '/receipts', {})).status).not.toBe(200);
  });

  it('finiquitos: al cancelar el préstamo aparece su certificado con sello verificable; si se anula el pago, desaparece', async () => {
    const h = await makeHarness();
    const admin = await h.login();
    const get = async (tok: string, url: string) => (await h.call(tok, 'GET', url)).body.data;
    const loans = (await get(admin, '/loans')) as Any[];
    const mine = loans.find((l) => l.status === 'DESEMBOLSADO')!;
    const other = loans.find((l) => l.member_id !== mine.member_id)!;
    const { tok } = await socioLogin(h, admin, mine.member_id);

    // Mientras debe, no hay finiquito.
    expect(await get(tok, '/me/finiquitos')).toEqual([]);
    const early = await h.call(tok, 'GET', `/me/finiquitos/${mine.id}`);
    expect(early.status).toBe(409);
    expect(early.body.code).toBe('LOAN_NOT_SETTLED');
    expect((await h.call(admin, 'GET', `/loans/${mine.id}/finiquito`)).body.code).toBe('LOAN_NOT_SETTLED');

    // Cancela el préstamo completo.
    const today = (await get(tok, '/me/account')).as_of as string;
    const quote = await get(admin, `/loans/${mine.id}/payoff?date=${today}`);
    const accounts = (await get(admin, '/accounts')) as Any[];
    const account = accounts.find((a) => a.code === 'NORMAL') ?? accounts[0]!;
    const rec = await post(h, admin, '/receipts', { member_id: mine.member_id, business_date: today, account_id: account.id, method: 'EFECTIVO', lines: [{ type: 'LOAN', loan_id: mine.id, amount: quote.total }], idempotency_key: 'finiquito-pago-0001' });
    expect(rec.status, JSON.stringify(rec.body)).toBe(200);
    expect((await get(admin, `/loans/${mine.id}`)).status).toBe('CANCELADO_POR_PAGO');

    const list = (await get(tok, '/me/finiquitos')) as Any[];
    expect(list).toHaveLength(1);
    expect(list[0]).toMatchObject({ loan_id: mine.id, number: mine.number, principal: mine.principal, refinanced_by_number: null });
    const doc = (await get(tok, `/me/finiquitos/${mine.id}`)) as Any;
    expect(doc).toMatchObject({ loan_id: mine.id, number: mine.number, issued_on: today, member: { code: expect.any(String), kind: 'SOCIO' } });
    expect(doc.member.doc_number).toBeTruthy();
    expect(doc.paid.capital).toBe(mine.principal);
    expect(Number(doc.paid.total)).toBeGreaterThanOrEqual(Number(mine.principal));
    expect(doc.seal).toMatchObject({ stage: 'FINIQUITO', algorithm: 'coopasaportes-SELLO-v1' });
    // El personal ve el mismo certificado y su código se verifica como finiquito, distinto del de la entrega.
    expect(((await get(admin, `/loans/${mine.id}/finiquito`)) as Any).seal.code).toBe(doc.seal.code);
    expect((await get(admin, `/loans/${mine.id}/seal`)).stage).toBe('DESEMBOLSO');
    expect((await get(admin, `/loans/${mine.id}/seal`)).code).not.toBe(doc.seal.code);
    expect(await get(admin, `/documents/verify?code=${doc.seal.code}`)).toMatchObject({ valid: true, stage: 'FINIQUITO', loan_id: mine.id, status: 'CANCELADO_POR_PAGO' });

    // Nada ajeno: el certificado de otro afiliado no existe para este socio.
    expect((await h.call(tok, 'GET', `/me/finiquitos/${other.id}`)).status).toBe(404);

    // Si se anula el recibo, el préstamo vuelve a deberse: sin finiquito y el código impreso deja de valer.
    expect((await post(h, admin, `/receipts/${rec.body.data.id}/reverse`, { reason: 'Prueba del finiquito' })).status).toBe(200);
    expect(await get(tok, '/me/finiquitos')).toEqual([]);
    expect((await h.call(tok, 'GET', `/me/finiquitos/${mine.id}`)).body.code).toBe('LOAN_NOT_SETTLED');
    expect(await get(admin, `/documents/verify?code=${doc.seal.code}`)).toEqual({ valid: false });
  });

  it('el personal no usa el portal y un socio desactivado no entra', async () => {
    const h = await makeHarness();
    const admin = await h.login();
    expect((await h.call(admin, 'GET', '/me/account')).status).toBe(403);
    const members = (await h.call(admin, 'GET', '/members')).body.data as Any[];
    const { tok, user } = await socioLogin(h, admin, members[2]!.id, 'socio3');
    expect((await h.call(tok, 'GET', '/me/account')).status).toBe(200);
    await h.call(admin, 'PUT', `/users/${user.id}`, { active: false });
    expect((await h.call(tok, 'GET', '/me/account')).status).toBe(401);
  });
});
