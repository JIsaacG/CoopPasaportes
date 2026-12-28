/**
 * La API sobre PostgreSQL (PGlite, sin red, datos ficticios): lo que queda guardado y lo que la base exige además del servidor.
 * El resto del comportamiento se verifica corriendo todas las pruebas de la API con TEST_STORE=postgres.
 */
import { describe, expect, it } from 'vitest';
import { makeHarness } from './testkit.js';

type Any = Record<string, any>;

describe('API sobre PostgreSQL', () => {
  it('los datos personales quedan cifrados y el documento solo como índice ciego', async () => {
    const h = await makeHarness({ backend: 'postgres' });
    const t = await h.login();
    const created = await h.call(t, 'POST', '/members', { first_names: 'Ana', last_names: 'Ficticia', doc_number: '0801-1990-99887', rtn: '08011990998871', phone: '9999-0000', email: 'ana@ejemplo.hn' }, { 'Idempotency-Key': 'pg-member-0001' });
    expect(created.status, JSON.stringify(created.body)).toBe(200);
    const id = created.body.data.id as string;
    // La API devuelve los datos en claro a quien puede verlos...
    expect((await h.call(t, 'GET', `/members/${id}`)).body.data).toMatchObject({ doc_number: '0801-1990-99887', phone: '9999-0000', doc_key: 'DNI:0801199099887' });
    // ...pero en la base no hay texto en claro: ni en las columnas, ni en la respuesta guardada para la idempotencia, ni en la bitácora.
    const [m] = await h.owner!.query<Any>('SELECT doc_key, doc_last4, rtn_key FROM coopasaportes.member WHERE id = $1', [id]);
    expect(m).toMatchObject({ doc_last4: '9887' });
    expect(m!.doc_key).toMatch(/^h1:[0-9a-f]{64}$/);
    expect(m!.rtn_key).toMatch(/^h1:[0-9a-f]{64}$/);
    const dump = JSON.stringify(await h.owner!.query("SELECT encode(p.doc_number_enc, 'escape') AS d, encode(p.email_enc, 'escape') AS e FROM coopasaportes.member_pii p WHERE member_id = $1", [id]));
    expect(dump).not.toContain('0801');
    expect(dump).not.toContain('ana@ejemplo');
    const stored = JSON.stringify(await h.owner!.query('SELECT response FROM coopasaportes.idempotency_key WHERE scope LIKE $1', ['%pg-member-0001']));
    expect(stored).toContain('"enc"');
    expect(stored).not.toContain('0801');
    expect(JSON.stringify(await h.owner!.query('SELECT detail FROM coopasaportes.audit_log'))).not.toContain('0801-1990');
    // La misma clave de idempotencia devuelve lo mismo (descifrado).
    const again = await h.call(t, 'POST', '/members', { first_names: 'Ana', last_names: 'Ficticia', doc_number: '0801-1990-99887', rtn: '08011990998871', phone: '9999-0000', email: 'ana@ejemplo.hn' }, { 'Idempotency-Key': 'pg-member-0001' });
    expect(again.body.data.doc_number).toBe('0801-1990-99887');
    // Duplicado detectado por el índice ciego.
    expect((await h.call(t, 'POST', '/members', { first_names: 'Otra', last_names: 'Persona', doc_number: '0801199099887' })).body.code).toBe('DUPLICATE_MEMBER');
  });

  it('consulta ve los afiliados pero no sus datos personales', async () => {
    const h = await makeHarness({ backend: 'postgres' });
    const consulta = await h.login('consulta.demo', 'Consulta2026#demo');
    const list = (await h.call(consulta, 'GET', '/members')).body.data as Any[];
    expect(list.length).toBeGreaterThan(0);
    expect(list.every((m) => m.doc_number === '' && m.phone === '' && m.email === '')).toBe(true);
  });

  it('sesiones en la base: cerrar sesión, autenticación reciente y la aplicación sin propietario', async () => {
    const h = await makeHarness({ backend: 'postgres' });
    const t = await h.login();
    expect((await h.owner!.query<Any>('SELECT count(*)::int AS n FROM coopasaportes.user_session WHERE revoked_at IS NULL'))[0]!.n).toBeGreaterThanOrEqual(1);
    // Una sesión de hace una hora ya no vale para cambiar ajustes, usuarios ni anular cobros: se pide la contraseña.
    await h.owner!.query("UPDATE coopasaportes.user_session SET reauth_at = now() - interval '1 hour'");
    const blocked = await h.call(t, 'PUT', '/settings', { banner: 'Aviso de prueba' });
    expect(blocked.status).toBe(403);
    expect(blocked.body.code).toBe('REAUTH_REQUIRED');
    expect((await h.call(t, 'POST', '/auth/reauth', { password: 'otra-cosa' })).status).toBe(401);
    expect((await h.call(t, 'POST', '/auth/reauth', { password: 'coopasaportes2026#' })).status).toBe(200);
    expect((await h.call(t, 'PUT', '/settings', { banner: 'Aviso de prueba' })).status).toBe(200);
    // El límite de intentos vive en la base (compartido entre instancias).
    for (let i = 0; i < 5; i++) await h.call(null, 'POST', '/auth/login', { username: 'consulta.demo', password: 'mala' });
    expect((await h.call(null, 'POST', '/auth/login', { username: 'consulta.demo', password: 'Consulta2026#demo' })).body.code).toBe('LOGIN_LOCKED');
    expect((await h.owner!.query<Any>('SELECT count(*)::int AS n FROM coopasaportes.login_attempt'))[0]!.n).toBeGreaterThanOrEqual(5);
    // Cerrar sesión la revoca en la base.
    await h.call(t, 'POST', '/auth/logout');
    expect((await h.call(t, 'GET', '/auth/me')).status).toBe(401);
    // El usuario de las tareas automáticas no inicia sesión.
    expect((await h.call(null, 'POST', '/auth/login', { username: 'sistema', password: 'cualquiera' })).status).toBe(401);
  });
});
