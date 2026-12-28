import { describe, expect, it } from 'vitest';
import { passwordPolicyError } from './auth/password.js';
import type { Mailer, MailMessage } from './mail/mailer.js';
import { temporaryPassword, welcomeMessage } from './mail/welcome.js';
import { makeHarness, type Harness } from './testkit.js';
import { DEMO_PROOF } from './seed/seed.js';

type Any = Record<string, any>;

function fakeMailer(fail = false): Mailer & { outbox: MailMessage[] } {
  const outbox: MailMessage[] = [];
  return {
    outbox, from: 'coopasaportes <avisos@example.invalid>', host: 'smtp.example.invalid',
    async send(m) { if (fail) throw new Error('buzón no existe'); outbox.push(m); },
    async verify() {}};
}
const post = (h: Harness, t: string, url: string, body: unknown = {}) => h.call(t, 'POST', url, body);
/** Contraseñas temporales del texto del correo, en el orden de las cuentas. */
const passwordsIn = (m: MailMessage): string[] => [...m.text.matchAll(/Contraseña temporal: (\S+)/g)].map((x) => x[1] as string);

async function firstLogin(h: Harness, username: string, password: string): Promise<{ status: number; body: Any }> {
  return h.call(null, 'POST', '/auth/login', { username, password });
}

describe('usuarios con contraseña temporal por correo', () => {
  it('la contraseña temporal se copia fácil y cumple la política', () => {
    for (let i = 0; i < 200; i += 1) {
      const p = temporaryPassword();
      expect(p).toMatch(/^[A-Za-z2-9]{4}-[A-Za-z2-9]{4}-[A-Za-z2-9]{4}$/);
      expect(p).not.toMatch(/[01OIl]/);
      expect(passwordPolicyError(p)).toBeNull();
    }
  });

  it('administrador de aportaciones y Cuenta General que además es socia: dos cuentas en una operación y un solo correo', async () => {
    const mail = fakeMailer();
    const h = await makeHarness({ mailer: mail });
    const admin = await h.login();
    const members = (await h.call(admin, 'GET', '/members')).body.data as Any[];
    const socia = members.find((m) => (m.kind ?? 'SOCIO') === 'SOCIO')!;
    const r = await post(h, admin, '/users', {
      username: 'admin.productos', display_name: 'Persona de prueba', role: 'OPERADOR', extra_permissions: ['loans.disburse'],
      product_scope: ['NORMAL'], portal_member_id: socia.id, portal_username: 'persona@example.invalid', welcome_email: 'persona@example.invalid'});
    expect(r.status).toBe(200);
    const data = r.body.data as Any;
    expect(data.welcome).toEqual({ sent: true, to: 'persona@example.invalid' });
    expect(data.product_scope).toEqual(['NORMAL']);
    expect(data.member_id).toBeNull();
    expect(data.portal).toMatchObject({ username: 'persona@example.invalid', role: 'SOCIO', member_id: socia.id, permissions: ['self.read'], must_change_password: true });
    // La contraseña nunca vuelve al navegador.
    expect(JSON.stringify(r.body)).not.toMatch(/password_hash|scrypt\$/);

    expect(mail.outbox).toHaveLength(1);
    const m = mail.outbox[0]!;
    expect(m.to).toBe('persona@example.invalid');
    expect(m.subject).toContain('sus cuentas en línea');
    expect(m.text).toContain('Administrador Cuenta General y Administrador de aportaciones');
    expect(m.html).toContain('https://coopasaportes.test/android-chrome-192x192.png');
    const [staffPass, portalPass] = passwordsIn(m);
    expect(staffPass).toBeTruthy();
    expect(portalPass).toBeTruthy();
    expect(staffPass).not.toBe(portalPass);

    // Ninguna contraseña queda en la bitácora.
    const audit = JSON.stringify((await h.call(admin, 'GET', '/audit')).body.data);
    expect(audit).not.toContain(staffPass);
    expect(audit).not.toContain(portalPass);
    expect(audit).toContain('"welcome_email":true');

    // Las dos contraseñas sirven y obligan a cambiarlas.
    const staff = await firstLogin(h, 'admin.productos', staffPass!);
    expect(staff.status).toBe(200);
    expect(staff.body.data.must_change_password).toBe(true);
    const portal = await firstLogin(h, 'persona@example.invalid', portalPass!);
    expect(portal.status).toBe(200);
    expect(portal.body.data.user.role).toBe('SOCIO');
    // Cruzadas no sirven.
    expect((await firstLogin(h, 'admin.productos', portalPass!)).status).toBe(401);
  });

  it('si el socio ya tiene cuenta del portal no se crea ninguna de las dos', async () => {
    const mail = fakeMailer();
    const h = await makeHarness({ mailer: mail });
    const admin = await h.login();
    const socia = ((await h.call(admin, 'GET', '/members')).body.data as Any[])[0]!;
    expect((await post(h, admin, '/users', { username: 'ya.tiene', display_name: 'Prueba', role: 'SOCIO', member_id: socia.id, password: 'Inicial2026x' })).status).toBe(200);
    const before = ((await h.call(admin, 'GET', '/users')).body.data as Any[]).length;
    const r = await post(h, admin, '/users', { username: 'admin.dos', display_name: 'Prueba', role: 'OPERADOR', product_scope: [], portal_member_id: socia.id, portal_username: 'otra.cuenta', welcome_email: 'p@example.invalid' });
    expect(r.body.code).toBe('MEMBER_ALREADY_LINKED');
    expect(((await h.call(admin, 'GET', '/users')).body.data as Any[]).length).toBe(before);
    expect(mail.outbox).toHaveLength(0);
    // El mismo nombre para las dos cuentas tampoco.
    const other = ((await h.call(admin, 'GET', '/members')).body.data as Any[])[1]!;
    expect((await post(h, admin, '/users', { username: 'misma', display_name: 'Prueba', role: 'CONSULTA', portal_member_id: other.id, portal_username: 'MISMA', welcome_email: 'p@example.invalid' })).body.code).toBe('DUPLICATE_USER');
  });

  it('pide contraseña o correo; sin servidor de correo no crea nada', async () => {
    const sinCorreo = await makeHarness({ mailer: null });
    const t = await sinCorreo.login();
    const before = ((await sinCorreo.call(t, 'GET', '/users')).body.data as Any[]).length;
    expect((await post(sinCorreo, t, '/users', { username: 'sin.clave', display_name: 'Prueba', role: 'CONSULTA' })).body.code).toBe('PASSWORD_REQUIRED');
    expect((await post(sinCorreo, t, '/users', { username: 'por.correo', display_name: 'Prueba', role: 'CONSULTA', welcome_email: 'p@example.invalid' })).body.code).toBe('SMTP_NOT_CONFIGURED');
    expect((await post(sinCorreo, t, '/users', { username: 'mal.correo', display_name: 'Prueba', role: 'CONSULTA', welcome_email: 'no-es-correo' })).status).toBe(400);
    expect(((await sinCorreo.call(t, 'GET', '/users')).body.data as Any[]).length).toBe(before);
    // Solo quien administra usuarios.
    const op = await post(sinCorreo, t, '/users', { username: 'cajero', display_name: 'Cajero', role: 'OPERADOR', password: 'Cajero2026xx' });
    expect(op.status).toBe(200);
    const cajero = await sinCorreo.login('cajero', 'Cajero2026xx');
    expect((await post(sinCorreo, cajero, '/users', { username: 'intruso', display_name: 'X', role: 'GERENTE', welcome_email: 'p@example.invalid' })).status).toBe(403);
  });

  it('si el correo falla la cuenta queda creada y se puede enviar una contraseña nueva', async () => {
    const h = await makeHarness({ mailer: fakeMailer(true) });
    const admin = await h.login();
    const r = await post(h, admin, '/users', { username: 'consulta.uno', display_name: 'Consulta Uno', role: 'CONSULTA', welcome_email: 'c@example.invalid' });
    expect(r.status).toBe(200);
    expect(r.body.data.welcome).toEqual({ sent: false, to: 'c@example.invalid', error: 'buzón no existe' });

    const mail = fakeMailer();
    h.deps.mailer = mail;
    const reset = await h.call(admin, 'PUT', `/users/${r.body.data.id}`, { send_temporary_to: 'c@example.invalid' });
    expect(reset.status).toBe(200);
    expect(reset.body.data.welcome.sent).toBe(true);
    expect(mail.outbox[0]!.subject).toContain('contraseña temporal nueva');
    const [pass] = passwordsIn(mail.outbox[0]!);
    const login = await firstLogin(h, 'consulta.uno', pass!);
    expect(login.status).toBe(200);
    expect(login.body.data.must_change_password).toBe(true);
  });

  it('el correo escapa los datos y se lee sin imágenes ni enlace', () => {
    const m = welcomeMessage({ to: 'x@example.invalid', name: '<b>Ana</b>', coop: 'Cooperativa & Cía', appUrl: null, accounts: [{ title: 'Cuenta de trabajo', profile: 'Consulta', purpose: 'Ver', username: 'ana', password: 'Abc2-Def3-Ghj4' }] });
    expect(m.html).toContain('&lt;b&gt;Ana&lt;/b&gt;');
    expect(m.html).toContain('Cooperativa &amp; Cía');
    expect(m.html).not.toContain('<img');
    expect(m.html).not.toContain('href=');
    expect(m.text).toContain('Contraseña temporal: Abc2-Def3-Ghj4');
  });
});

describe('panel de una cuenta por producto', () => {
  it('cuenta solo los préstamos de su producto', async () => {
    const h = await makeHarness({ mailer: null });
    const admin = await h.login();
    const loans = (await h.call(admin, 'GET', '/loans')).body.data as Any[];
    const pass = 'Producto2026x';
    expect((await post(h, admin, '/users', { username: 'solo.aportaciones', display_name: 'aportaciones', role: 'OPERADOR', product_scope: [], password: pass })).status).toBe(200);
    const first = await h.login('solo.aportaciones', pass);
    const changed = await post(h, first, '/auth/change-password', { current_password: pass, new_password: 'Definitiva2026y' });
    expect(changed.status).toBe(200);
    const t = (changed.body.data.token as string | undefined) ?? first;
    const res = await h.call(t, 'GET', '/dashboard');
    expect(res.body).toMatchObject({ ok: true });
    const d = res.body.data as Any;
    const mine = loans.filter((l) => l.product_code === );
    expect(d.portfolio.active_loans).toBe(mine.filter((l) => l.status === 'DESEMBOLSADO').length);
    expect(d.loans_pending_decision).toBe(mine.filter((l) => l.status === 'SOLICITADO' || l.status === 'EN_REVISION').length);
    const all = (await h.call(admin, 'GET', '/dashboard')).body.data as Any;
    expect(all.portfolio.active_loans).toBe(loans.filter((l) => l.status === 'DESEMBOLSADO').length);
    expect(all.portfolio.active_loans).toBeGreaterThan(d.portfolio.active_loans);
  });
});

describe('cuenta de caja por producto', () => {
  it('el administrador de aportaciones recibe el aportaciones solo en la cuenta de aportaciones; gerencia, en cualquiera', async () => {
    const h = await makeHarness({ mailer: null });
    const admin = await h.login();
    const accounts = (await h.call(admin, 'GET', '/accounts')).body.data as Any[];
    const acc = (code: string) => accounts.find((a) => a.code === code)!.id as string;
    expect((await h.call(admin, 'PUT', '/settings', { portal_accounts: { PRESTAMO_GENERAL: acc('NORMAL'), general: acc(), AHORRO_aportaciones: acc() } })).status).toBe(200);
    const pass = 'aportaciones2026x';
    expect((await post(h, admin, '/users', { username: 'caja.aportaciones', display_name: 'aportaciones', role: 'OPERADOR', product_scope: [], password: pass })).status).toBe(200);
    const first = await h.login('caja.aportaciones', pass);
    const changed = await post(h, first, '/auth/change-password', { current_password: pass, new_password: 'Definitiva2026y' });
    const t = (changed.body.data.token as string | undefined) ?? first;
    const m = ((await h.call(admin, 'GET', '/members')).body.data as Any[]).find((x) => x.code === 'AF-0008')!;
    const body = (account_id: string, key: string, lines: Any[] = [{ type: amount: '100.00' }]) => ({ member_id: m.id, business_date: '2026-10-16', account_id, method: 'DEPOSITO', proof_data_url: DEMO_PROOF, lines, idempotency_key: key });

    const wrong = await post(h, t, '/receipts', body(acc(), 'scope-acc-01'));
    expect(wrong.status).toBe(403);
    expect(wrong.body.message).toContain('cuenta de aportaciones');
    expect((await post(h, t, '/receipts', body(acc(), 'scope-acc-02'))).status).toBe(200);
    // La aportación general no es de su producto, ni en su propia cuenta.
    expect((await post(h, t, '/receipts', body(acc(), 'scope-acc-03', [{ type: 'CONTRIBUTION', amount: '100.00' }]))).status).toBe(403);
    // Gerencia (sin alcance) sigue usando cualquier cuenta.
    expect((await post(h, admin, '/receipts', body(acc('APORTACIONES'), 'scope-acc-04'))).status).toBe(200);
  });
});

describe('aprobación de préstamos por producto', () => {
  it('el administrador de un producto aprueba los préstamos de su producto, no los de otro ni los que solicitó', async () => {
    const h = await makeHarness({ mailer: null });
    const admin = await h.login();
    const op = await h.login('operador.demo', 'Operador2026#demo');
    const products = (await h.call(admin, 'GET', '/products')).body.data as Any[];
    const active = (code: string) => products.find((p) => p.product_code === code && p.status === 'ACTIVE')!;
    const m = ((await h.call(admin, 'GET', '/members')).body.data as Any[]).find((x) => x.code === 'AF-0003')!;
    const request = async (t: string, code: string, principal: string, key: string) => {
      const r = await post(h, t, '/loans', { product_id: active(code).id, member_id: m.id, principal, installments: 6, disbursement_date: '2026-10-16', purpose: 'Prueba', idempotency_key: key });
      expect(r.status).toBe(200);
      return r.body.data.id as string;
    };
    const pass = 'General2026x';
    const created = await post(h, admin, '/users', { username: 'aprueba.general', display_name: 'Cuenta General', role: 'OPERADOR', product_scope: ['NORMAL'], password: pass });
    expect(created.status).toBe(200);
    expect(created.body.data.permissions).toEqual(expect.arrayContaining(['loans.approve', 'loans.disburse']));
    const first = await h.login('aprueba.general', pass);
    const changed = await post(h, first, '/auth/change-password', { current_password: pass, new_password: 'Definitiva2026y' });
    const t = (changed.body.data.token as string | undefined) ?? first;

    const normal = await request(op, 'NORMAL', '2000.00', 'scope-approve-01');
    const rapido = await request(op, '1000.00', 'scope-approve-02');
    const approved = await post(h, t, `/loans/${normal}/approve`);
    expect(approved.status).toBe(200);
    expect(approved.body.data.status).toBe('APROBADO');
    expect((await post(h, t, `/loans/${rapido}/approve`)).status).toBe(403);
    expect((await post(h, t, `/loans/${rapido}/reject`, { reason: 'No es de su producto' })).status).toBe(403);
    // Lo que solicitó él mismo lo aprueba otra persona.
    const own = await request(t, 'NORMAL', '1500.00', 'scope-approve-03');
    const self = await post(h, t, `/loans/${own}/approve`);
    expect(self.status).toBe(403);
    expect(self.body.message).toContain('no puede aprobarlo');
    // La caja sin producto asignado sigue sin aprobar.
    expect((await post(h, op, `/loans/${rapido}/approve`)).status).toBe(403);
  });
});
