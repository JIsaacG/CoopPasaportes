/**
 * Pruebas del esquema PostgreSQL (db/migrations) sobre PGlite: PostgreSQL real en memoria, sin red ni datos reales.
 * Todo dato aquí es ficticio. Lo que depende del pooler de Neon se verifica aparte (neon.pooler.test.ts).
 *
 * Con SCHEMA_TEST_NEON=1 corre contra DATABASE_URL_UNPOOLED (una rama de pruebas de Neon, conexión directa, no el pooler):
 * se niega si NEON_BRANCH es "main" o si la base ya tiene el esquema, porque aplica las migraciones y deja datos de prueba.
 */
import { randomUUID } from 'node:crypto';
import { PGlite } from '@electric-sql/pglite';
import pgDriver from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { migrate } from './migrate.js';
import { BACKUP_LOGIN, ensureBackupLogin, neonClientConfig } from './neon.js';

type Row = Record<string, any>;
interface Db { query(sql: string, params?: unknown[]): Promise<{ rows: unknown[] }>; exec(sql: string): Promise<unknown>; close(): Promise<void> }
let db: Db;
const q = async <T = Row>(sql: string, params?: unknown[]): Promise<T[]> => (await db.query(sql, params)).rows as T[];
const exec = async (sql: string): Promise<void> => { await db.exec(sql); };

async function openDb(): Promise<Db> {
  const url = process.env.SCHEMA_TEST_NEON === '1' ? process.env.DATABASE_URL_UNPOOLED : undefined;
  if (!url) {
    if (process.env.SCHEMA_TEST_NEON === '1') throw new Error('SCHEMA_TEST_NEON=1 requiere DATABASE_URL_UNPOOLED (cargue .env.neon.pruebas con --env-file)');
    const lite = await PGlite.create();
    return { query: (s, p) => lite.query(s, p), exec: (s) => lite.exec(s), close: () => lite.close() };
  }
  const branch = process.env.NEON_BRANCH;
  if (!branch || branch === 'main') throw new Error('SCHEMA_TEST_NEON solo contra una rama de pruebas: defina NEON_BRANCH con su nombre (nunca "main")');
  const client = new pgDriver.Client(neonClientConfig(url));
  await client.connect();
  const [{ n }] = (await client.query<{ n: number }>("SELECT count(*)::int AS n FROM pg_namespace WHERE nspname = 'coopasaportes'")).rows as [{ n: number }];
  if (n > 0) { await client.end(); throw new Error(`La rama ${branch} ya tiene el esquema coopasaportes: restablézcala (Reset from parent) antes de repetir las pruebas`); }
  return { query: (s, p) => client.query(s, p as unknown[]), exec: (s) => client.query(s), close: () => client.end() };
}
afterAll(async () => { await db?.close(); });

/** Ejecuta `fn` como la aplicación (rol coopasaportes_app) en una transacción con el contexto del token. */
async function asApp<T>(token: string | null, fn: () => Promise<T>): Promise<T> {
  await exec('BEGIN');
  try {
    await exec('SET LOCAL ROLE coopasaportes_app');
    if (token !== null) await q('SELECT * FROM ctx_open($1)', [token]);
    const out = await fn();
    await exec('COMMIT');
    return out;
  } catch (e) {
    await exec('ROLLBACK').catch(() => undefined);
    throw e;
  }
}
/** Lo mismo como propietario (migraciones e importación). */
async function asOwner<T>(fn: () => Promise<T>): Promise<T> {
  await exec('BEGIN');
  try {
    const out = await fn();
    await exec('COMMIT');
    return out;
  } catch (e) {
    await exec('ROLLBACK').catch(() => undefined);
    throw e;
  }
}
const count = async (table: string): Promise<number> => Number((await q<{ n: number }>(`SELECT count(*)::int AS n FROM ${table}`))[0]!.n);

const HASH = '$argon2id$v=19$m=19456,t=2,p=1$c2FsdGRlcHJ1ZWJh$aGFzaGRlcHJ1ZWJh';
const id = { a: randomUUID(), b: randomUUID(), product: randomUUID(), general: randomUUID(), caja: randomUUID() };
const user: Record<string, string> = {};
const tok: Record<string, string> = {};
let folio = 0;
const nextFolio = () => `REC-2026-${String(++folio).padStart(6, '0')}`;

async function newUser(name: string, role: string, opts: { member?: string; extra?: string[]; scope?: string[] } = {}): Promise<string> {
  const uid = randomUUID();
  await q('INSERT INTO app_user (id, username, display_name, role, extra_permissions, password_hash, member_id, product_scope) VALUES ($1, $2, $2, $3, $4, $5, $6, $7::text[]::codigo_producto[])',
    [uid, name, role, opts.extra ?? [], HASH, opts.member ?? null, opts.scope ?? []]);
  return uid;
}
const session = async (uid: string, mfa = true): Promise<string> => (await q<{ t: string }>('SELECT session_create($1, $2, $3, $4) AS t', [uid, mfa, '127.0.0.1', 'vitest']))[0]!.t;

/** Asiento con sus líneas [cuenta, debe, haber] (dentro de una transacción ya abierta). */
async function entry(lines: [string, string, string][], opts: { reverses?: string; reason?: string } = {}): Promise<string> {
  const ev = randomUUID();
  const je = randomUUID();
  await q("INSERT INTO event (id, type, actor, business_date) VALUES ($1, 'prueba.asiento', 'vitest', current_date)", [ev]);
  await q('INSERT INTO journal_entry (id, entry_date, event_id, description, reverses_entry_id, reversal_reason) VALUES ($1, current_date, $2, $3, $4, $5)',
    [je, ev, 'Asiento de prueba', opts.reverses ?? null, opts.reason ?? null]);
  let n = 0;
  for (const [account, debit, credit] of lines) await q('INSERT INTO journal_line (entry_id, line_no, account, debit, credit) VALUES ($1, $2, $3, $4, $5)', [je, ++n, account, debit, credit]);
  return je;
}

/** Recibo de aportación completo: asiento, recibo, línea y movimiento de ahorro. */
async function contribution(member: string, amount: string, ref = ''): Promise<{ receipt: string; entry: string; move: string }> {
  const je = await entry([['TESORERIA:GENERAL', amount, '0'], ['APORTACIONES_AFILIADOS', '0', amount]]);
  const receipt = randomUUID();
  const move = randomUUID();
  await q("INSERT INTO receipt (id, folio, member_id, business_date, account_id, method, external_ref, total, created_by, command_id, journal_entry_id) VALUES ($1, $2, $3, current_date, $4, 'DEPOSITO', $5, $6, 'cajero', gen_random_uuid(), $7)",
    [receipt, nextFolio(), member, id.general, ref, amount, je]);
  await q("INSERT INTO receipt_allocation (receipt_id, line_no, component, amount) VALUES ($1, 1, 'CONTRIBUTION', $2)", [receipt, amount]);
  await q("INSERT INTO savings_move (id, member_id, move_date, kind, amount, source, receipt_id) VALUES ($1, $2, current_date, 'APORTE', $3, 'SISTEMA', $4)", [move, member, amount, receipt]);
  return { receipt, entry: je, move };
}

beforeAll(async () => {
  db = await openDb();
  await migrate({ exec, query: q });
  // PostgreSQL 16+ no deja que quien crea un rol lo asuma por defecto. Solo las pruebas lo necesitan (SET LOCAL ROLE);
  // la API entra con su propio login, miembro de coopasaportes_app (db/neon.ts).
  if (process.env.SCHEMA_TEST_NEON === '1') await exec('GRANT coopasaportes_app TO CURRENT_USER WITH INHERIT FALSE, SET TRUE');
  await exec('SET search_path = coopasaportes, public');
  await asOwner(async () => {
    await q("INSERT INTO settings (name, contribution_day, test_environment) VALUES ('coopasaportes (pruebas)', 30, true)");
    await q(`INSERT INTO member (id, code, status, first_names, last_names, doc_type, doc_key, join_date, created_by) VALUES
      ($1, 'S-0001', 'ACTIVO', 'Ana', 'Ficticia', 'DNI', 'DNI:hmac-a', '2024-01-01', 'vitest'),
      ($2, 'S-0002', 'ACTIVO', 'Beto', 'Ficticio', 'DNI', 'DNI:hmac-b', '2024-01-01', 'vitest')`, [id.a, id.b]);
    await q("INSERT INTO member_pii (member_id, doc_number_enc, key_version) VALUES ($1, $2, 1), ($3, $2, 1)", [id.a, Buffer.concat([Buffer.from([1]), Buffer.alloc(40, 7)]), id.b]);
    user.gerente = await newUser('gerente', 'GERENTE');
    user.cajero = await newUser('cajero', 'OPERADOR');
    user.auditor = await newUser('auditor', 'CONSULTA');
    user.admin = await newUser('admin', 'ADMIN_TECNICO');
    user.socioA = await newUser('socio.a', 'SOCIO', { member: id.a });
    user.socioB = await newUser('socio.b', 'SOCIO', { member: id.b });
    user.sinmfa = await newUser('cajero2', 'OPERADOR');
    await q(`INSERT INTO product_version (id, product_code, version, name, status, effective_from, annual_nominal_rate, repayment_frequency, amortization_method,
      interest_basis, late_interest, created_by, approved_by) VALUES ($1, 'NORMAL', 1, 'Préstamo regular', 'ACTIVE', '2024-01-01', 0.15, 'MONTHLY', 'LEVEL_PAYMENT',
      'MENSUAL_SALDO', '{"enabled": false}', 'vitest', 'vitest')`, [id.product]);
    await q("INSERT INTO treasury_account (id, code, name, kind) VALUES ($1, 'GENERAL', 'Cuenta General', 'BANCO'), ($2, 'CAJA2', 'Caja', 'CAJA')", [id.general, id.caja]);
    for (const k of ['gerente', 'cajero', 'auditor', 'admin', 'socioA', 'socioB']) tok[k] = await session(user[k]!);
    tok.sinmfa = await session(user.sinmfa!, false);
  });
  // Movimientos base: una aportación de cada socio.
  await asApp(tok.cajero!, async () => { await contribution(id.a, '500.00'); await contribution(id.b, '300.00'); });
}, 120_000);

describe('roles y privilegios de la base', () => {
  it('la aplicación no es propietaria, no es superusuario y no salta RLS', async () => {
    const [r] = await q<Row>("SELECT rolsuper, rolbypassrls, rolcreaterole, rolcreatedb, rolcanlogin FROM pg_roles WHERE rolname = 'coopasaportes_app'");
    expect(r).toEqual({ rolsuper: false, rolbypassrls: false, rolcreaterole: false, rolcreatedb: false, rolcanlogin: false });
    const owned = await q<Row>("SELECT count(*)::int AS n FROM pg_tables WHERE schemaname = 'coopasaportes' AND tableowner = 'coopasaportes_app'");
    expect(owned[0]!.n).toBe(0);
  });

  it('la aplicación no crea tablas, no borra la bitácora y no lee sesiones ni contraseñas', async () => {
    await expect(asApp(tok.gerente!, () => q('CREATE TABLE coopasaportes.intrusa (x int)'))).rejects.toThrow(/permission denied/);
    await expect(asApp(tok.gerente!, () => q('DELETE FROM audit_log'))).rejects.toThrow(/permission denied/);
    await expect(asApp(tok.gerente!, () => q('TRUNCATE audit_log'))).rejects.toThrow(/permission denied/);
    await expect(asApp(tok.gerente!, () => q('SELECT * FROM user_session'))).rejects.toThrow(/permission denied/);
    await expect(asApp(tok.admin!, () => q('SELECT password_hash FROM app_user'))).rejects.toThrow(/permission denied/);
    await expect(asApp(tok.gerente!, () => q('DELETE FROM receipt'))).rejects.toThrow(/permission denied/);
  });
});

describe('contexto de sesión y RLS', () => {
  it('sin contexto no hay acceso a ningún dato', async () => {
    const seen = await asApp(null, async () => Promise.all(['member', 'member_pii', 'loan', 'receipt', 'savings_move', 'journal_line', 'audit_log', 'settings'].map(count)));
    expect(seen).toEqual([0, 0, 0, 0, 0, 0, 0, 0]);
    await expect(asApp(null, () => q("INSERT INTO member (code, first_names, last_names, doc_type, doc_key, created_by) VALUES ('S-0099', 'X', 'Y', 'DNI', 'k-99', 'x')")))
      .rejects.toThrow(/row-level security/);
  });

  it('un socio solo ve sus propios datos, nunca los de otro', async () => {
    const mine = await asApp(tok.socioA!, async () => ({
      members: await q<Row>('SELECT id FROM member'), pii: await q<Row>('SELECT member_id FROM member_pii'),
      moves: await q<Row>('SELECT member_id FROM savings_move'), receipts: await q<Row>('SELECT member_id FROM receipt'),
      allocations: await count('receipt_allocation'), journal: await count('journal_line')}));
    expect(mine.members.map((r) => r.id)).toEqual([id.a]);
    expect(mine.pii.map((r) => r.member_id)).toEqual([id.a]);
    expect(new Set(mine.moves.map((r) => r.member_id))).toEqual(new Set([id.a]));
    expect(new Set(mine.receipts.map((r) => r.member_id))).toEqual(new Set([id.a]));
    expect(mine.allocations).toBe(1);
    expect(mine.journal).toBe(0); // la contabilidad no es del socio
    const other = await asApp(tok.socioA!, () => q('SELECT * FROM member WHERE id = $1', [id.b]));
    expect(other).toHaveLength(0);
    await expect(asApp(tok.socioA!, () => contribution(id.a, '10.00'))).rejects.toThrow(/row-level security/);
  });

  it('un token falso o reutilizado de otra transacción no da contexto (aislamiento con pooling)', async () => {
    expect(await asApp('token-inventado', () => count('member'))).toBe(0);
    // Simula una conexión del pool que arrastra el contexto: se fija a nivel de sesión, no de transacción.
    await asApp(null, async () => {
      await q("SELECT set_config('coopasaportes.session_token', $1, false)", [tok.gerente]);
      await q("SELECT set_config('coopasaportes.session_tx', pg_backend_pid()::text || '@' || ((extract(epoch FROM now()) * 1000000)::bigint)::text, false)");
      expect(await count('member')).toBe(2); // dentro de esa misma transacción sí vale
    });
    expect(await asApp(null, () => count('member'))).toBe(0); // en la siguiente, no
    await exec('RESET coopasaportes.session_token; RESET coopasaportes.session_tx');
    expect(await asApp(null, () => count('member'))).toBe(0); // tras COMMIT el ajuste queda vacío, no NULL
  });

  it('la sesión revocada, vencida o de un usuario al que se le cambió el rol ya no vale', async () => {
    const u = await asOwner(() => newUser('temporal', 'OPERADOR'));
    const t1 = await session(u);
    expect(await asApp(t1, () => count('member'))).toBe(2);
    await q('SELECT session_revoke($1, $2)', [t1, 'Prueba de cierre']);
    expect(await asApp(t1, () => count('member'))).toBe(0);

    const t2 = await session(u);
    await q("UPDATE user_session SET idle_expires_at = now() - interval '1 second' WHERE token_hash = sha256(convert_to($1, 'UTF8'))", [t2]);
    expect(await asApp(t2, () => count('member'))).toBe(0);
    expect((await q<Row>('SELECT session_touch($1) AS ok', [t2]))[0]!.ok).toBe(false);

    const t3 = await session(u);
    await q("UPDATE app_user SET role = 'CONSULTA' WHERE id = $1", [u]);
    expect(await asApp(t3, () => count('member'))).toBe(0);
    const [s] = await q<Row>('SELECT revoke_reason FROM user_session WHERE token_hash = sha256(convert_to($1, \'UTF8\'))', [t3]);
    expect(s!.revoke_reason).toMatch(/permisos/);
  });

  it('el personal sin MFA no puede modificar datos financieros', async () => {
    expect(await asApp(tok.sinmfa!, () => count('member'))).toBe(2); // puede consultar
    await expect(asApp(tok.sinmfa!, () => contribution(id.a, '10.00'))).rejects.toThrow(/row-level security/);
  });

  it('el auditor de consulta no ve datos personales cifrados ni registra cobros', async () => {
    expect(await asApp(tok.auditor!, () => count('member'))).toBe(2);
    expect(await asApp(tok.auditor!, () => count('member_pii'))).toBe(0);
    expect(await asApp(tok.gerente!, () => count('member_pii'))).toBe(2);
    await expect(asApp(tok.auditor!, () => contribution(id.a, '10.00'))).rejects.toThrow(/row-level security/);
  });

  it('administración de usuarios: solo gerencia la combina, sin autoescalamiento y con autenticación reciente', async () => {
    // 0004: el administrador general (gerencia + usuarios) es un riesgo aceptado; caja nunca administra usuarios.
    await asOwner(() => newUser('admin.general', 'GERENTE', { extra: ['users.manage'] }));
    await expect(asOwner(() => newUser('caja.admin', 'OPERADOR', { extra: ['users.manage'] }))).rejects.toThrow(/solo_gerencia_combina_admin/);
    await expect(asApp(tok.gerente!, () => q("INSERT INTO app_user (username, display_name, role, password_hash) VALUES ('nuevo', 'Nuevo', 'OPERADOR', $1)", [HASH])))
      .rejects.toThrow(/row-level security/);
    await asApp(tok.admin!, () => q("INSERT INTO app_user (username, display_name, role, password_hash) VALUES ('nuevo', 'Nuevo', 'OPERADOR', $1)", [HASH]));
    await expect(asApp(tok.admin!, () => q("UPDATE app_user SET role = 'GERENTE' WHERE id = $1", [user.admin]))).rejects.toThrow(/propio rol/);
    await q("UPDATE user_session SET reauth_at = now() - interval '1 hour' WHERE token_hash = sha256(convert_to($1, 'UTF8'))", [tok.admin]);
    await expect(asApp(tok.admin!, () => q("UPDATE app_user SET display_name = 'Otro' WHERE username = 'nuevo'"))).rejects.toThrow(/row-level security/);
    await q('SELECT session_reauth($1, true)', [tok.admin]);
    await asApp(tok.admin!, () => q("UPDATE app_user SET display_name = 'Otro' WHERE username = 'nuevo'"));
  });
});

describe('integridad financiera', () => {
  it('los importes tienen 2 decimales y nunca se redondean en silencio', async () => {
    await expect(asApp(tok.cajero!, () => entry([['TESORERIA:GENERAL', '10.005', '0'], ['APORTACIONES_AFILIADOS', '0', '10.005']]))).rejects.toThrow(/dinero_rango_y_escala/);
    await expect(asApp(tok.cajero!, () => entry([['TESORERIA:GENERAL', '-5.00', '0'], ['APORTACIONES_AFILIADOS', '0', '-5.00']]))).rejects.toThrow(/dinero_no_negativo/);
    // Tipo base real de cada columna (recorre los dominios anidados, que information_schema muestra como USER-DEFINED).
    const base = await q<Row>(`WITH RECURSIVE b AS (
        SELECT c.relname AS tabla, a.attname AS columna, a.atttypid AS t FROM pg_attribute a JOIN pg_class c ON c.oid = a.attrelid
        JOIN pg_namespace n ON n.oid = c.relnamespace WHERE n.nspname = 'coopasaportes' AND c.relkind = 'r' AND a.attnum > 0 AND NOT a.attisdropped
        UNION ALL SELECT b.tabla, b.columna, ty.typbasetype FROM b JOIN pg_type ty ON ty.oid = b.t WHERE ty.typtype = 'd')
      SELECT b.tabla, b.columna, ty.typname FROM b JOIN pg_type ty ON ty.oid = b.t WHERE ty.typtype <> 'd'`);
    expect(base.filter((c) => ['float4', 'float8', 'money'].includes(c.typname))).toEqual([]);
    const money = base.filter((c) => ['total', 'amount', 'debit', 'credit', 'principal', 'expected', 'paid', 'balance'].includes(c.columna));
    expect(money.length).toBeGreaterThan(10);
    expect(money.filter((c) => c.typname !== 'numeric')).toEqual([]);
  });

  it('un asiento descuadrado, de una sola línea o con debe y haber a la vez se rechaza', async () => {
    await expect(asApp(tok.cajero!, () => entry([['TESORERIA:GENERAL', '100.00', '0'], ['APORTACIONES_AFILIADOS', '0', '90.00']]))).rejects.toThrow(/descuadrado/);
    await expect(asApp(tok.cajero!, () => entry([['TESORERIA:GENERAL', '100.00', '0']]))).rejects.toThrow(/dos líneas/);
    await expect(asApp(tok.cajero!, () => entry([['TESORERIA:GENERAL', '100.00', '100.00'], ['APORTACIONES_AFILIADOS', '0', '0']]))).rejects.toThrow(/debe_o_haber/);
  });

  it('los asientos y movimientos confirmados no se editan ni se borran, ni siquiera como propietario', async () => {
    await expect(asOwner(() => q("UPDATE journal_line SET debit = debit + 1 WHERE account = 'TESORERIA:GENERAL'"))).rejects.toThrow(/solo admite inserciones/);
    await expect(asOwner(() => q('DELETE FROM journal_entry'))).rejects.toThrow(/solo admite inserciones/);
    await expect(asOwner(() => q('TRUNCATE journal_line CASCADE'))).rejects.toThrow(/solo admite inserciones/);
    await expect(asOwner(() => q('UPDATE receipt SET total = 1'))).rejects.toThrow(/solo se corrige con un reverso/);
    await expect(asOwner(() => q('UPDATE savings_move SET amount = 1'))).rejects.toThrow(/solo se anula una vez/);
  });

  it('el saldo de caja sale solo de los asientos y una cuenta con saldo no se desactiva', async () => {
    const cols = await q<Row>("SELECT column_name FROM information_schema.columns WHERE table_schema = 'coopasaportes' AND table_name = 'treasury_account'");
    expect(cols.map((c) => c.column_name)).not.toContain('balance');
    const [b] = await asApp(tok.cajero!, () => q<Row>("SELECT balance FROM treasury_balance WHERE code = 'GENERAL'"));
    expect(b!.balance).toBe('800.00');
    await expect(asApp(tok.gerente!, () => q("UPDATE treasury_account SET active = false WHERE code = 'GENERAL'"))).rejects.toThrow(/tiene saldo/);
    await asApp(tok.gerente!, () => q("UPDATE treasury_account SET active = false WHERE code = 'CAJA2'"));
    await expect(asApp(tok.gerente!, () => q("UPDATE treasury_account SET code = 'OTRA' WHERE code = 'GENERAL'"))).rejects.toThrow(/no se cambian/);
  });

  it('un recibo cuadra con sus líneas y una referencia bancaria no se cobra dos veces', async () => {
    await expect(asApp(tok.cajero!, async () => {
      const c = await contribution(id.a, '50.00');
      await q("INSERT INTO receipt_allocation (receipt_id, line_no, component, amount) VALUES ($1, 2, 5)", [c.receipt]);
    })).rejects.toThrow(/las líneas suman/);
    await asApp(tok.cajero!, () => contribution(id.a, '40.00', 'BAC-778899'));
    await expect(asApp(tok.cajero!, () => contribution(id.b, '40.00', ' bac-778899 '))).rejects.toThrow(/receipt_referencia_uq/);
    await expect(asOwner(() => q(`INSERT INTO receipt (id, folio, member_id, business_date, account_id, method, total, created_by, command_id)
      SELECT gen_random_uuid(), folio, member_id, business_date, account_id, method, total, created_by, gen_random_uuid() FROM receipt LIMIT 1`))).rejects.toThrow(/receipt_folio_key/);
  });

  it('un cobro solo se corrige con un reverso espejo, con motivo y una sola vez', async () => {
    const c = await asApp(tok.cajero!, () => contribution(id.b, '25.00', 'TRX-001'));
    const reverse = (reason: string, lines: [string, string, string][]) => asApp(tok.gerente!, async () => {
      const je = await entry(lines, { reverses: c.entry, reason });
      await q('INSERT INTO receipt_reversal (receipt_id, reason, reversed_by, journal_entry_id) VALUES ($1, $2, $3, $4)', [c.receipt, reason, user.gerente, je]);
      await q('UPDATE savings_move SET reversal_receipt_id = $1 WHERE id = $2', [c.receipt, c.move]);
    });
    await expect(reverse('Error', [['TESORERIA:GENERAL', '0', '20.00'], ['APORTACIONES_AFILIADOS', '20.00', '0']])).rejects.toThrow(/no es el espejo/);
    await expect(asApp(tok.cajero!, async () => {
      const je = await entry([['TESORERIA:GENERAL', '0', '25.00'], ['APORTACIONES_AFILIADOS', '25.00', '0']], { reverses: c.entry, reason: 'Cajero' });
      await q('INSERT INTO receipt_reversal (receipt_id, reason, reversed_by, journal_entry_id) VALUES ($1, $2, $3, $4)', [c.receipt, 'Cajero', user.cajero, je]);
    })).rejects.toThrow(/row-level security/);
    await reverse('Depósito duplicado', [['TESORERIA:GENERAL', '0', '25.00'], ['APORTACIONES_AFILIADOS', '25.00', '0']]);
    const [r] = await q<Row>('SELECT reversed FROM receipt WHERE id = $1', [c.receipt]);
    expect(r!.reversed).toBe(true);
    await expect(reverse('Otra vez', [['TESORERIA:GENERAL', '0', '25.00'], ['APORTACIONES_AFILIADOS', '25.00', '0']])).rejects.toThrow(/duplicate key|unique/);
    // Anulado el primero, la misma referencia bancaria se puede registrar bien.
    await asApp(tok.cajero!, () => contribution(id.b, '25.00', 'TRX-001'));
  });

  it('un retiro no deja saldo negativo', async () => {
    await expect(asApp(tok.cajero!, () => q("INSERT INTO savings_move (id, member_id, move_date, kind, amount, source) VALUES (gen_random_uuid(), $1, current_date, 'RETIRO', 999999, 'SISTEMA')", [id.a])))
      .rejects.toThrow(/saldo negativo/);
  });

  it('préstamos: sin autoaprobación, transiciones válidas y condiciones congeladas', async () => {
    const loan = randomUUID();
    const insert = (requester: string) => q(`INSERT INTO loan (id, number, member_id, product_version_id, product_code, status, principal, installments, purpose, requested_at, requested_by, origin)
      VALUES ($1, 'PR-2026-' || lpad((floor(random() * 900000) + 1)::text, 6, '0'), $2, $3, 'NORMAL', 'SOLICITADO', 10000, 12, 'Prueba', now(), $4, 'SISTEMA')`, [loan, id.a, id.product, requester]);
    // El solicitante es quien registra (0011): lo registra gerencia y gerencia no se lo aprueba.
    await asApp(tok.gerente!, () => insert(user.gerente!));
    await expect(asApp(tok.gerente!, () => q("UPDATE loan SET status = 'APROBADO', approved_by = $2, approved_at = now(), contract = '{\"rate\": \"0.15\"}' WHERE id = $1", [loan, user.gerente])))
      .rejects.toThrow(/no_autoaprobacion/);
    await expect(asApp(tok.gerente!, () => q('INSERT INTO loan_approval (loan_id, approver) VALUES ($1, $2)', [loan, user.gerente]))).rejects.toThrow(/no puede aprobarlo/);
    await expect(asApp(tok.cajero!, () => q("UPDATE loan SET status = 'DESEMBOLSADO', disbursed_at = now(), disbursement_date = current_date, disbursement_account_id = $2 WHERE id = $1", [loan, id.general])))
      .rejects.toThrow(/no permitida/);

    const loan2 = randomUUID();
    await asApp(tok.cajero!, () => q(`INSERT INTO loan (id, number, member_id, product_version_id, product_code, status, principal, installments, purpose, requested_at, requested_by, origin)
      VALUES ($1, 'PR-2026-000777', $2, $3, 'NORMAL', 'SOLICITADO', 10000, 12, 'Prueba', now(), $4, 'SISTEMA')`, [loan2, id.a, id.product, user.cajero]));
    await asApp(tok.gerente!, async () => {
      await q("UPDATE loan SET status = 'APROBADO', approved_by = $2, approved_at = now(), contract = '{\"rate\": \"0.15\"}' WHERE id = $1", [loan2, user.gerente]);
      await q("INSERT INTO loan_schedule_row (loan_id, n, due_date, opening_balance, capital, interest, fees, payment, closing_balance) VALUES ($1, 1, current_date + 30, 10000, 10000, 125, 0, 10125, 0)", [loan2]);
    });
    await expect(asApp(tok.gerente!, () => q("UPDATE loan SET contract = '{\"rate\": \"0.01\"}' WHERE id = $1", [loan2]))).rejects.toThrow(/no se cambian retroactivamente/);
    await expect(asApp(tok.gerente!, () => q('UPDATE loan SET principal = 50000 WHERE id = $1', [loan2]))).rejects.toThrow(/quedan fijos/);
    await asApp(tok.cajero!, () => q("UPDATE loan SET status = 'DESEMBOLSADO', disbursed_at = now(), disbursement_date = current_date, disbursement_account_id = $2 WHERE id = $1", [loan2, id.general]));
    await expect(asApp(tok.cajero!, () => q('UPDATE loan_schedule_row SET interest = 0 WHERE loan_id = $1', [loan2]))).rejects.toThrow(/no se modifica/);
    // El socio ve su préstamo y su plan; el otro socio no.
    expect(await asApp(tok.socioA!, () => count('loan_schedule_row'))).toBe(1);
    expect(await asApp(tok.socioB!, () => count('loan_schedule_row'))).toBe(0);
  });

  it('las condiciones de un producto aprobado no cambian y solo hay una versión activa', async () => {
    await expect(asApp(tok.gerente!, () => q('UPDATE product_version SET annual_nominal_rate = 0.30 WHERE id = $1', [id.product]))).rejects.toThrow(/cree una versión nueva/);
    await expect(asOwner(() => q(`INSERT INTO product_version (product_code, version, name, status, effective_from, annual_nominal_rate, repayment_frequency, amortization_method,
      interest_basis, late_interest, created_by, approved_by) VALUES ('NORMAL', 2, 'Otra', 'ACTIVE', '2025-01-01', 0.2, 'MONTHLY', 'LEVEL_PAYMENT', 'MENSUAL_SALDO', '{}', 'x', 'x')`)))
      .rejects.toThrow(/product_version_un_activo_uq/);
  });

  it('idempotencia y control de concurrencia', async () => {
    const insertKey = () => q("INSERT INTO idempotency_key (scope, user_id, command, request_hash, command_id) VALUES ('k:1', $1, 'receipt.create', repeat('a', 64), gen_random_uuid())", [user.cajero]);
    await asApp(tok.cajero!, insertKey);
    await expect(asApp(tok.cajero!, insertKey)).rejects.toThrow(/duplicate key/);
    const [m] = await q<Row>('SELECT revision FROM member WHERE id = $1', [id.a]);
    const stale = Number(m!.revision);
    const first = await asApp(tok.cajero!, () => q('UPDATE member SET notes = $3 WHERE id = $1 AND revision = $2 RETURNING revision', [id.a, stale, 'cambio 1']));
    const second = await asApp(tok.cajero!, () => q('UPDATE member SET notes = $3 WHERE id = $1 AND revision = $2 RETURNING revision', [id.a, stale, 'cambio 2']));
    expect(first).toEqual([{ revision: stale + 1 }]);
    expect(second).toEqual([]); // la segunda escritura con la revisión vieja no pisa la primera
    const [h] = await q<Row>("SELECT actor_user_id, old_row ->> 'notes' AS antes FROM row_history WHERE table_name = 'member' ORDER BY id DESC LIMIT 1");
    expect(h).toEqual({ actor_user_id: user.cajero, antes: '' });
  });

  it('un cierre confirmado no cambia y los períodos no se solapan', async () => {
    const closing = (cid: string, start: string, end: string) => q(`INSERT INTO closing (id, label, period_start, period_end, monthly_rate, status, income, utility, theoretical_total, factor, distributed, surplus, source, confirmed_at, confirmed_by)
      VALUES ($1, 'Cierre ' || $2, $2::date, $3::date, 0.0125, 'CONFIRMADO', '{}', 100, 100, 1, 100, 0, 'SISTEMA', now(), 'gerente')`, [cid, start, end]);
    const c1 = randomUUID();
    await asApp(tok.gerente!, () => closing(c1, '2025-01-01', '2025-12-31'));
    await expect(asApp(tok.gerente!, () => q('UPDATE closing SET utility = 999 WHERE id = $1', [c1]))).rejects.toThrow(/está confirmado/);
    await expect(asApp(tok.gerente!, () => closing(randomUUID(), '2025-06-01', '2026-05-31'))).rejects.toThrow(/se solapa/);
    await asApp(tok.gerente!, () => closing(randomUUID(), '2025-12-31', '2026-12-31'));
  });

  it('la fecha de negocio fija solo existe en pruebas y los datos personales no se guardan en claro', async () => {
    await expect(asOwner(() => q("UPDATE settings SET test_environment = false, demo_as_of = '2026-07-06'"))).rejects.toThrow(/fecha_fija_solo_en_pruebas/);
    await expect(asOwner(() => q("UPDATE member_pii SET phone_enc = convert_to('+504 9999-9999 número en claro', 'UTF8') WHERE member_id = $1", [id.a]))).rejects.toThrow(/cifrado_formato/);
  });

  it('la conciliación compara los registros con la contabilidad', async () => {
    const rows = await asApp(tok.gerente!, () => q<Row>('SELECT cuenta, segun_registros, segun_contabilidad FROM reconciliation ORDER BY cuenta'));
    const aport = rows.find((r) => r.cuenta === 'APORTACIONES_AFILIADOS')!;
    expect(aport.segun_registros).toBe(aport.segun_contabilidad);
  });
});

describe('cuentas por producto y revisión de movimientos (0004)', () => {
  const loanRow = (lid: string, code: string, product: string, requester: string) => q(`INSERT INTO loan (id, number, member_id, product_version_id, product_code, status, principal, installments, purpose, requested_at, requested_by, origin)
    VALUES ($1, $2, $3, $4, $5::codigo_producto, 'SOLICITADO', 5000, 6, 'Prueba', now(), $6, 'SISTEMA')`, [lid, code, id.a, product, 'NORMAL', requester]);

  it('cada cuenta escribe solo en su producto', async () => {
    const tokens = await asOwner(async () => {
      const spin = await newUser('spinoff', 'OPERADOR', { scope: [] });
      const general = await newUser('prestamo.general', 'OPERADOR', { scope: ['NORMAL'] });
      const aportaciones = await newUser('ahorro.aportaciones', 'OPERADOR', { scope: [] });
      return { spin: await session(spin), spinId: spin, general: await session(general), aportaciones: await session(aportaciones), generalId: general };
    });
    await expect(asApp(tokens.spin, () => loanRow(randomUUID(), 'PR-2026-000901', id.product, tokens.spinId))).rejects.toThrow(/row-level security/);
    await asApp(tokens.general, () => loanRow(randomUUID(), 'PR-2026-000902', id.product, tokens.generalId));
    // Aportación: es de la Cuenta General; aportaciones no la cobra.
    await expect(asApp(tokens.aportaciones, () => contribution(id.a, '15.00'))).rejects.toThrow(/row-level security/);
    await asApp(tokens.general, () => contribution(id.a, '15.00'));
    await expect(asApp(tokens.general, () => q("INSERT INTO savings_move (id, member_id, move_date, kind, amount, source) VALUES (gen_random_uuid(), $1, current_date, 10, 'SISTEMA')", [id.a])))
      .rejects.toThrow(/row-level security/);
    await asApp(tokens.aportaciones, () => q("INSERT INTO savings_move (id, member_id, move_date, kind, amount, source) VALUES (gen_random_uuid(), $1, current_date, 10, 'SISTEMA')", [id.a]));
    await expect(asOwner(() => newUser('socio.con.alcance', 'SOCIO', { member: id.b, scope: ['NORMAL'] }))).rejects.toThrow(/socio_sin_alcance|socio_vinculado|duplicate/);
  });

  it('el administrador de un producto aprueba solo los préstamos de su producto y nunca los que solicitó (0010)', async () => {
    const t = await asOwner(async () => {
      const general = await newUser('aprueba.general', 'OPERADOR', { scope: ['NORMAL'] });
      const spin = await newUser('aprueba.spinoff', 'OPERADOR', { scope: [] });
      return { general: await session(general), generalId: general, spin: await session(spin), spinId: spin, sinMfa: await session(general, false) };
    });
    const approve = (token: string, loan: string, approver: string) => asApp(token, () => q('INSERT INTO loan_approval (loan_id, approver) VALUES ($1, $2)', [loan, approver]));
    const loan = randomUUID();
    await asApp(tok.gerente!, () => loanRow(loan, 'PR-2026-000910', id.product, user.gerente!));
    // La caja sin alcance no aprueba; General no aprueba un préstamo de la Cuenta General; sin MFA tampoco.
    await expect(approve(tok.cajero!, loan, user.cajero!)).rejects.toThrow(/row-level security/);
    await expect(approve(t.spin, loan, t.spinId)).rejects.toThrow(/row-level security/);
    await expect(approve(t.sinMfa, loan, t.generalId)).rejects.toThrow(/row-level security/);
    // Ni a nombre de otra persona.
    await expect(approve(t.general, loan, user.auditor!)).rejects.toThrow(/row-level security/);
    await approve(t.general, loan, t.generalId);
    // Lo que solicitó él mismo lo aprueba otra persona.
    const own = randomUUID();
    await asApp(t.general, () => loanRow(own, 'PR-2026-000911', id.product, t.generalId));
    await expect(approve(t.general, own, t.generalId)).rejects.toThrow(/no puede aprobarlo/);
    await approve(tok.gerente!, own, user.gerente!);
  });

  it('nadie revisa sus propios movimientos y cada uno se revisa una sola vez', async () => {
    // La caja registra en la bitácora pero no puede leerla (ni con RETURNING): el id se toma como propietario.
    const insertAudit = async (token: string, action: string) => {
      await asApp(token, () => q("INSERT INTO audit_log (actor, action, entity, entity_id) VALUES ('x', $1, 'loan', '1')", [action]));
      return q<Row>('SELECT id FROM audit_log ORDER BY chain_pos DESC LIMIT 1');
    };
    const [mov] = await insertAudit(tok.cajero!, 'loan.request');
    const [other] = await insertAudit(tok.cajero!, 'member.create');
    const review = (token: string, auditId: string) => asApp(token, () => q("INSERT INTO movement_review (audit_id, reviewed_by, note) VALUES ($1, $2, 'ok')", [auditId, user.gerente]));
    const [mine] = await insertAudit(tok.gerente!, 'loan.approve');
    await expect(review(tok.cajero!, mine!.id)).rejects.toThrow(/row-level security/); // caja no revisa movimientos de otros
    await expect(review(tok.gerente!, other!.id)).rejects.toThrow(/no es un movimiento revisable/);
    await review(tok.gerente!, mov!.id);
    await expect(review(tok.auditor!, mov!.id)).rejects.toThrow(/duplicate key/);
    const [r] = await q<Row>('SELECT reviewed_by FROM movement_review WHERE audit_id = $1', [mov!.id]);
    expect(r!.reviewed_by).toBe(user.gerente);
    await expect(review(tok.gerente!, mine!.id)).rejects.toThrow(/sus propios movimientos/);
    await review(tok.auditor!, mine!.id); // los de gerencia los revisa Consulta
  });
});

describe('auditoría y autenticación', () => {
  it('el actor y la hora de la bitácora salen de la sesión, no de la aplicación', async () => {
    await asApp(tok.cajero!, () => q("INSERT INTO audit_log (actor, actor_user_id, at, action, entity, entity_id) VALUES ('suplantado', $1, '2020-01-01', 'prueba.accion', 'x', '1')", [user.gerente]));
    await asApp(null, () => q("INSERT INTO audit_log (actor, at, action, entity, entity_id, result, reason) VALUES ('anonimo', '2020-01-01', 'auth.login', 'user', 'nadie', 'DENEGADO', 'Credenciales inválidas')"));
    const rows = await q<Row>("SELECT actor_user_id, actor_role, at > now() - interval '1 minute' AS reciente FROM audit_log ORDER BY chain_pos DESC LIMIT 2");
    expect(rows).toEqual([{ actor_user_id: null, actor_role: null, reciente: true }, { actor_user_id: user.cajero, actor_role: 'OPERADOR', reciente: true }]);
    await expect(asApp(tok.cajero!, () => q("INSERT INTO audit_log (actor, action, entity, entity_id, detail) VALUES ('x', 'prueba.accion', 'x', '1', '{\"new_password\": \"secreto\"}')")))
      .rejects.toThrow(/sin_secretos/);
    await expect(asApp(tok.cajero!, () => q("INSERT INTO audit_log (actor, action, entity, entity_id, result) VALUES ('x', 'prueba.accion', 'x', '1', 'DENEGADO')"))).rejects.toThrow(/denegado_con_motivo/);
  });

  it('límite de intentos compartido y recuperación de contraseña de un solo uso', async () => {
    for (let i = 0; i < 5; i++) await asApp(null, () => q('SELECT auth_record_attempt($1, false)', ['ana|10.0.0.1']));
    expect((await asApp(null, () => q<Row>('SELECT auth_retry_after($1) AS s', ['ana|10.0.0.1'])))[0]!.s).toBeGreaterThan(0);
    expect((await asApp(null, () => q<Row>('SELECT auth_retry_after($1) AS s', ['ana|10.0.0.2'])))[0]!.s).toBe(0);
    await asApp(null, () => q('SELECT auth_record_attempt($1, true)', ['ana|10.0.0.1']));
    expect((await asApp(null, () => q<Row>('SELECT auth_retry_after($1) AS s', ['ana|10.0.0.1'])))[0]!.s).toBe(0);

    const u = await asOwner(() => newUser('olvidadizo', 'OPERADOR'));
    const t = await session(u);
    expect((await asApp(null, () => q<Row>('SELECT password_reset_create($1) AS t', ['no-existe'])))[0]!.t).toBeNull();
    const [r] = await asApp(null, () => q<Row>('SELECT password_reset_create($1) AS t', ['olvidadizo']));
    const newHash = '$argon2id$v=19$m=19456,t=2,p=1$bnVldmFzYWw$bnVldm9oYXNo';
    expect((await asApp(null, () => q<Row>('SELECT password_reset_complete($1, $2) AS ok', [r!.t, newHash])))[0]!.ok).toBe(true);
    expect((await asApp(null, () => q<Row>('SELECT password_reset_complete($1, $2) AS ok', [r!.t, newHash])))[0]!.ok).toBe(false);
    expect(await asApp(t, () => count('member'))).toBe(0); // cambiar la contraseña cerró sus sesiones
  });

  it('la cadena de la bitácora detecta una alteración hecha por el propietario', async () => {
    expect(await q('SELECT * FROM audit_verify()')).toEqual([]);
    await exec('ALTER TABLE audit_log DISABLE TRIGGER solo_insercion');
    await q("UPDATE audit_log SET entity_id = 'alterado' WHERE chain_pos = 1");
    await exec('ALTER TABLE audit_log ENABLE TRIGGER solo_insercion');
    expect(await q('SELECT chain_pos::int AS pos, problem FROM audit_verify()')).toEqual([{ pos: 1, problem: 'contenido alterado' }]);
  });
});

describe('ajustes para el adaptador de la aplicación (0005)', () => {
  it('la versión de los datos solo se entrega con sesión y avanza con cada evento', async () => {
    expect((await asApp(null, () => q<Row>('SELECT data_version() AS v')))[0]!.v).toBeNull();
    const before = Number((await asApp(tok.gerente!, () => q<Row>('SELECT data_version() AS v')))[0]!.v);
    expect(before).toBe(await count('event'));
    await asApp(tok.cajero!, () => q("INSERT INTO event (id, type, actor, business_date) VALUES (gen_random_uuid(), 'prueba.version', 'vitest', current_date)"));
    expect(Number((await asApp(tok.gerente!, () => q<Row>('SELECT data_version() AS v')))[0]!.v)).toBe(before + 1);
  });

  it('el RTN no se repite entre afiliados (índice ciego)', async () => {
    await asOwner(() => q("UPDATE member SET rtn_key = 'h1:rtn-a' WHERE id = $1", [id.a]));
    await expect(asOwner(() => q("UPDATE member SET rtn_key = 'h1:rtn-a' WHERE id = $1", [id.b]))).rejects.toThrow(/member_rtn_key_uq/);
  });

  it('un dividendo sin cierre solo vale en la liquidación del socio', async () => {
    const move = (cmd: string) => q("INSERT INTO savings_move (id, member_id, move_date, kind, amount, source, command_id) VALUES (gen_random_uuid(), $1, current_date, 'DIVIDENDO', 10, 'SISTEMA', $2)", [id.a, cmd]);
    await expect(asApp(tok.cajero!, () => move(randomUUID()))).rejects.toThrow(/solo sale de un cierre o de la liquidación/);
    const cmd = randomUUID();
    await asApp(tok.cajero!, async () => {
      await q("INSERT INTO event (id, type, actor, business_date) VALUES ($1, 'member.liquidated', 'vitest', current_date)", [cmd]);
      await move(cmd);
    });
  });

  it('de la tabla real solo se borran filas sin pagos vigentes, y queda en el historial', async () => {
    const loan = randomUUID();
    await asOwner(async () => {
      await q(`INSERT INTO loan (id, number, member_id, product_version_id, product_code, status, principal, installments, purpose, requested_at, origin, disbursed_at, disbursement_date)
        VALUES ($1, 'PR-2026-000900', $2, $3, 'NORMAL', 'DESEMBOLSADO', 1000, 2, 'Prueba', now(), 'IMPORTADO', now(), current_date)`, [loan, id.a, id.product]);
      await q(`INSERT INTO loan_ledger_line (loan_id, n, due_date, opening, interest, paid, capital, closing, source) VALUES
        ($1, 1, current_date, 1000, 12.5, 100, 87.5, 912.5, 'IMPORTADO'), ($1, 2, current_date + 30, 912.5, 11.41, 0, -11.41, 923.91, 'SISTEMA')`, [loan]);
      await q("INSERT INTO loan_payment (loan_id, ledger_n, pay_date, amount) VALUES ($1, 1, current_date, 100)", [loan]);
    });
    await expect(asApp(tok.cajero!, () => q('DELETE FROM loan_ledger_line WHERE loan_id = $1 AND n = 1', [loan]))).rejects.toThrow(/tiene pagos vigentes/);
    await expect(asApp(tok.auditor!, () => q('DELETE FROM loan_ledger_line WHERE loan_id = $1 AND n = 2 RETURNING 1', [loan]))).resolves.toEqual([]);
    await asApp(tok.cajero!, () => q('DELETE FROM loan_ledger_line WHERE loan_id = $1 AND n = 2', [loan]));
    expect(await q<Row>("SELECT op FROM row_history WHERE table_name = 'loan_ledger_line' AND row_pk = $1", [`${loan}#2`])).toEqual([{ op: 'D' }]);
  });

  it('la referencia de un adjunto admite rutas largas y rechaza mayúsculas', async () => {
    const doc = (key: string, kind: string) => q("INSERT INTO member_document (member_id, kind, object_key, content_type, size_bytes, sha256, uploaded_by) VALUES ($1, $2, $3, 'image/png', 10, $4, 'cajero')",
      [id.a, kind, key, Buffer.alloc(32, 1)]);
    await asApp(tok.cajero!, () => doc(`documents/socios/${'a'.repeat(250)}/foto.png`, 'PHOTO'));
    await expect(asApp(tok.cajero!, () => doc('documents/Socios/Foto.png', 'RTN'))).rejects.toThrow(/member_document_object_key_check/);
  });

  it('un cobro sin comprobante lo marca gerencia con motivo; la marca no se cambia y el comprobante se adjunta después', async () => {
    const c = await asApp(tok.cajero!, () => contribution(id.a, '15.00'));
    const mark = (reason: string) => q("INSERT INTO receipt_proof_pending (receipt_id, reason, marked_by) VALUES ($1, $2, 'gerente')", [c.receipt, reason]);
    await expect(asApp(tok.gerente!, () => mark('  '))).rejects.toThrow(/motivo_del_pendiente/);
    await expect(asApp(tok.cajero!, () => mark('Sin boleta'))).rejects.toThrow(/row-level security/);
    await expect(asApp(tok.auditor!, () => mark('Sin boleta'))).rejects.toThrow(/row-level security|permission denied/);
    await asApp(tok.gerente!, () => mark('Depósito histórico: la boleta no está en el archivo'));
    await expect(asApp(tok.gerente!, () => q("UPDATE receipt_proof_pending SET reason = 'otro' WHERE receipt_id = $1", [c.receipt]))).rejects.toThrow(/solo admite inserciones|permission denied/);
    await expect(asOwner(() => q('DELETE FROM receipt_proof_pending WHERE receipt_id = $1', [c.receipt]))).rejects.toThrow(/solo admite inserciones/);
    // Subsanado: el comprobante llega después como una fila más (lo adjunta caja); la marca queda como constancia.
    await asApp(tok.cajero!, () => q("INSERT INTO receipt_proof (receipt_id, object_key, content_type, size_bytes, sha256, uploaded_by) VALUES ($1, $2, 'image/png', 10, $3, 'cajero')",
      [c.receipt, `documents/socios/s_0001/ahorro/general/tarde_${c.receipt}.png`, Buffer.alloc(32, 2)]));
    expect(await asApp(tok.cajero!, () => q('SELECT 1 FROM receipt_proof_pending p JOIN receipt_proof f USING (receipt_id) WHERE p.receipt_id = $1', [c.receipt]))).toHaveLength(1);
  });

  it('la tarea automática lee los datos personales (correo de los recordatorios); consulta no', async () => {
    const tarea = await asOwner(() => newUser('tarea.prueba', 'SISTEMA'));
    const t = await session(tarea);
    expect(await asApp(t, () => count('member_pii'))).toBe(2);
    expect(await asApp(tok.auditor!, () => count('member_pii'))).toBe(0);
  });
});

describe('pagos reportados desde el portal del socio (0007)', () => {
  const sha = (n: number) => Buffer.alloc(32, n);
  /** Reporte de pago (dentro de una transacción ya abierta). */
  const report = async (o: { member?: string; by?: string; kind?: string; product?: string; loan?: string | null; amount?: string; date?: string; sha?: number } = {}): Promise<string> => {
    const rid = randomUUID();
    await q(`INSERT INTO payment_report (id, member_id, kind, product_code, loan_id, amount, deposit_date, object_key, content_type, size_bytes, sha256, reported_by)
      VALUES ($1, $2, $3, $4::codigo_producto, $5, $6, $7::date, $8, 'image/png', 10, $9, $10)`,
      [rid, o.member ?? id.a, o.kind ?? 'APORTACION', o.product ?? 'NORMAL', o.loan ?? null, o.amount ?? '500.00', o.date ?? '2026-01-15',
        `documents/pendientes_de_verificacion/s_0001/pago_${rid}.png`, sha(o.sha ?? 3), o.by ?? user.socioA]);
    return rid;
  };
  const decide = (rid: string, o: { status?: string; reason?: string; receipt?: string | null; key?: string; sha?: number; by?: string } = {}) =>
    q('INSERT INTO payment_report_decision (report_id, status, reason, receipt_id, object_key, sha256, decided_by) VALUES ($1, $2, $3, $4, $5, $6, $7)',
      [rid, o.status ?? 'RECHAZADO', o.reason ?? '', o.receipt ?? null, o.key ?? `documents/socios/s_0001/pagos_rechazados/pago_${rid}.png`, sha(o.sha ?? 3), o.by ?? user.gerente]);
  /** Recibo de aportación con fecha del depósito y su comprobante en la carpeta oficial (lo registra quien aprueba). */
  const approvedReceipt = async (member: string, amount: string, shaN = 3): Promise<{ receipt: string; key: string }> => {
    const je = await entry([['TESORERIA:GENERAL', amount, '0'], ['APORTACIONES_AFILIADOS', '0', amount]]);
    const receipt = randomUUID();
    await q("INSERT INTO receipt (id, folio, member_id, business_date, account_id, method, external_ref, total, created_by, command_id, journal_entry_id) VALUES ($1, $2, $3, '2026-01-15', $4, 'DEPOSITO', '', $5, 'gerente', gen_random_uuid(), $6)",
      [receipt, nextFolio(), member, id.general, amount, je]);
    await q("INSERT INTO receipt_allocation (receipt_id, line_no, component, amount) VALUES ($1, 1, 'CONTRIBUTION', $2)", [receipt, amount]);
    const key = `documents/socios/s_0001/ahorro/general/aprobado_${receipt}.png`;
    await q("INSERT INTO receipt_proof (receipt_id, object_key, content_type, size_bytes, sha256, uploaded_by) VALUES ($1, $2, 'image/png', 10, $3, 'socio.a')", [receipt, key, sha(shaN)]);
    return { receipt, key };
  };

  it('solo el propio socio reporta, a su nombre, y lo que reporta es coherente', async () => {
    const mine = await asApp(tok.socioA!, () => report());
    expect(await asApp(tok.socioA!, () => q<Row>('SELECT id FROM payment_report'))).toEqual([{ id: mine }]);
    expect(await asApp(tok.socioB!, () => count('payment_report'))).toBe(0);
    expect(await asApp(tok.cajero!, () => count('payment_report'))).toBeGreaterThan(0);
    await expect(asApp(tok.socioA!, () => report({ member: id.b }))).rejects.toThrow(/row-level security/);
    await expect(asApp(tok.socioA!, () => report({ by: user.socioB }))).rejects.toThrow(/row-level security/);
    await expect(asApp(tok.cajero!, () => report({ by: user.cajero }))).rejects.toThrow(/row-level security/);
    await expect(asApp(tok.socioA!, () => report({ kind: 'CUOTA', loan: randomUUID() }))).rejects.toThrow(/préstamo vigente del mismo afiliado/);
    await expect(asApp(tok.socioA!, () => report({ kind: 'CUOTA' }))).rejects.toThrow(/prestamo_del_pago/);
    await expect(asApp(tok.socioA!, () => report({ product: 'INVALIDO' }))).rejects.toThrow(/producto_del_pago/);
    await expect(asApp(tok.socioA!, () => report({ date: '2999-01-01' }))).rejects.toThrow(/deposito_no_futuro/);
    await expect(asApp(tok.socioA!, () => report({ amount: '0' }))).rejects.toThrow(/monto_positivo/);
    // Un cliente no aporta (aunque lo intentara el propietario, que no pasa por RLS).
    const cliente = randomUUID();
    await asOwner(() => q("INSERT INTO member (id, code, kind, status, first_names, last_names, doc_type, doc_key, join_date, created_by) VALUES ($1, 'C-0001', 'CLIENTE', 'ACTIVO', 'Cora', 'Ficticia', 'DNI', 'DNI:hmac-c', '2024-01-01', 'vitest')", [cliente]));
    await expect(asOwner(() => report({ member: cliente, by: user.gerente }))).rejects.toThrow(/Solo los socios reportan aportaciones/);
  });

  it('el rechazo lleva motivo y el archivo que se mueve es el mismo que subió el socio', async () => {
    const rid = await asApp(tok.socioA!, () => report());
    await expect(asApp(tok.socioA!, () => decide(rid, { reason: 'Me apruebo solo', by: user.socioA }))).rejects.toThrow(/row-level security/);
    await expect(asApp(tok.gerente!, () => decide(rid, { reason: '  ' }))).rejects.toThrow(/rechazo_con_motivo/);
    await expect(asApp(tok.gerente!, () => decide(rid, { reason: 'No aparece', by: user.cajero }))).rejects.toThrow(/row-level security/);
    await expect(asApp(tok.gerente!, () => decide(rid, { reason: 'No aparece', sha: 9 }))).rejects.toThrow(/la huella no coincide/);
    await asApp(tok.gerente!, () => decide(rid, { reason: 'El depósito no aparece en el banco' }));
    // Una sola decisión, sin cambios ni borrados (ni como propietario).
    await expect(asApp(tok.gerente!, () => decide(rid, { reason: 'Otra vez', key: `documents/socios/s_0001/pagos_rechazados/otra_${rid}.png` }))).rejects.toThrow(/duplicate key|payment_report_decision_pkey/);
    await expect(asApp(tok.gerente!, () => q("UPDATE payment_report_decision SET reason = 'otro' WHERE report_id = $1", [rid]))).rejects.toThrow(/solo admite inserciones|permission denied/);
    await expect(asOwner(() => q('DELETE FROM payment_report_decision WHERE report_id = $1', [rid]))).rejects.toThrow(/solo admite inserciones/);
    await expect(asOwner(() => q('UPDATE payment_report SET amount = 1 WHERE id = $1', [rid]))).rejects.toThrow(/solo admite inserciones/);
  });

  it('la aprobación lleva un recibo del mismo socio con ese comprobante; corregir exige motivo; decide solo quien opera el producto', async () => {
    const spin = await asOwner(async () => session(await newUser('verifica.spinoff', 'OPERADOR', { scope: [] })));
    const rid = await asApp(tok.socioA!, () => report({ amount: '500.00' }));
    await expect(asApp(tok.gerente!, () => decide(rid, { status: 'APROBADO', reason: 'x' }))).rejects.toThrow(/aprobado_con_recibo/);
    await expect(asApp(tok.gerente!, async () => { const r = await approvedReceipt(id.b, '500.00'); await decide(rid, { status: 'APROBADO', receipt: r.receipt, key: r.key }); }))
      .rejects.toThrow(/mismo afiliado que reportó/);
    await expect(asApp(tok.gerente!, async () => { const r = await approvedReceipt(id.a, '500.00', 7); await decide(rid, { status: 'APROBADO', receipt: r.receipt, key: r.key }); }))
      .rejects.toThrow(/debe llevar el comprobante que subió el socio/);
    await expect(asApp(tok.gerente!, async () => { const r = await approvedReceipt(id.a, '450.00'); await decide(rid, { status: 'APROBADO', receipt: r.receipt, key: r.key }); }))
      .rejects.toThrow(/escriba el motivo de la corrección/);
    await expect(asApp(spin, async () => { const r = await approvedReceipt(id.a, '450.00'); await decide(rid, { status: 'APROBADO', receipt: r.receipt, key: r.key, reason: 'Corregido' }); }))
      .rejects.toThrow(/row-level security/);
    await asApp(tok.gerente!, async () => { const r = await approvedReceipt(id.a, '450.00'); await decide(rid, { status: 'APROBADO', receipt: r.receipt, key: r.key, reason: 'El comprobante dice 450' }); });
    const [d] = await asApp(tok.socioA!, () => q<Row>('SELECT status, reason FROM payment_report_decision WHERE report_id = $1', [rid]));
    expect(d).toEqual({ status: 'APROBADO', reason: 'El comprobante dice 450' });
  });

  it('la cuenta fija de cada producto para el portal solo admite las tres áreas', async () => {
    await expect(asOwner(() => q(`UPDATE settings SET portal_accounts = '{"OTRA": "x"}'`))).rejects.toThrow(/cuentas_del_portal/);
    await asOwner(() => q(`UPDATE settings SET portal_accounts = jsonb_build_object('PRESTAMO_GENERAL', $1::text)`, [id.general]));
  });
});

describe('anular un préstamo de carga histórica (0008)', () => {
  /** Préstamo histórico (IMPORTADO) ya desembolsado, con una fila de su plan. */
  async function historical(number: string): Promise<string> {
    const loan = randomUUID();
    await asApp(tok.gerente!, async () => {
      await q(`INSERT INTO loan (id, number, member_id, product_version_id, product_code, status, principal, installments, purpose, requested_at, origin, disbursed_at, disbursement_date, disbursement_account_id)
        VALUES ($1, $2, $3, $4, 'NORMAL', 'DESEMBOLSADO', 1500, 3, 'Prueba', now(), 'IMPORTADO', now(), current_date, $5)`, [loan, number, id.a, id.product, id.general]);
      await q("INSERT INTO loan_schedule_row (loan_id, n, due_date, opening_balance, capital, interest, fees, payment, closing_balance) VALUES ($1, 1, current_date + 30, 1500, 1500, 30, 0, 1530, 0)", [loan]);
    });
    return loan;
  }
  const annul = (loan: string, reason: string | null) => asApp(tok.gerente!, () => q("UPDATE loan SET status = 'ANULADO', closed_at = now(), closed_reason = $2 WHERE id = $1", [loan, reason]));

  it('solo con motivo, sin recibos vigentes, solo los de carga histórica, y no vuelve atrás', async () => {
    const loan = await historical('PR-2026-008801');
    await expect(annul(loan, null)).rejects.toThrow(/necesita fecha y motivo/);
    await expect(annul(loan, '  ')).rejects.toThrow(/necesita fecha y motivo/);

    // Con un pago vigente no se anula; anulado el recibo (reverso espejo), sí.
    const receipt = randomUUID();
    const je = await asApp(tok.gerente!, async () => {
      const e = await entry([['TESORERIA:GENERAL', '525.00', '0'], ['CARTERA_CREDITOS', '0', '525.00']]);
      await q("INSERT INTO receipt (id, folio, member_id, business_date, account_id, method, total, created_by, command_id, journal_entry_id) VALUES ($1, $2, $3, current_date, $4, 'DEPOSITO', 525, 'gerente', gen_random_uuid(), $5)",
        [receipt, nextFolio(), id.a, id.general, e]);
      await q("INSERT INTO receipt_allocation (receipt_id, line_no, component, amount, loan_id, period) VALUES ($1, 1, 'CAPITAL', 525, $2, 1)", [receipt, loan]);
      return e;
    });
    await expect(annul(loan, 'Fecha de entrega equivocada')).rejects.toThrow(/recibos vigentes/);
    await asApp(tok.gerente!, async () => {
      const rev = await entry([['TESORERIA:GENERAL', '0', '525.00'], ['CARTERA_CREDITOS', '525.00', '0']], { reverses: je, reason: 'Préstamo cargado con fecha equivocada' });
      await q('INSERT INTO receipt_reversal (receipt_id, reason, reversed_by, journal_entry_id) VALUES ($1, $2, $3, $4)', [receipt, 'Préstamo cargado con fecha equivocada', user.gerente, rev]);
    });
    await annul(loan, 'Fecha de entrega equivocada');
    const [l] = await q<Row>('SELECT status, closed_reason FROM loan WHERE id = $1', [loan]);
    expect(l).toMatchObject({ status: 'ANULADO', closed_reason: 'Fecha de entrega equivocada' });

    // Anulado es definitivo y su plan no cambia.
    await expect(asApp(tok.gerente!, () => q("UPDATE loan SET status = 'DESEMBOLSADO' WHERE id = $1", [loan]))).rejects.toThrow(/no permitida: ANULADO → DESEMBOLSADO/);
    await expect(asApp(tok.gerente!, () => q('UPDATE loan_schedule_row SET interest = 0 WHERE loan_id = $1', [loan]))).rejects.toThrow(/no se modifica/);

    // Un préstamo nacido en el sistema no se anula así.
    const sys = randomUUID();
    await asApp(tok.cajero!, () => q(`INSERT INTO loan (id, number, member_id, product_version_id, product_code, status, principal, installments, purpose, requested_at, requested_by, origin)
      VALUES ($1, 'PR-2026-008802', $2, $3, 'NORMAL', 'SOLICITADO', 1500, 3, 'Prueba', now(), $4, 'SISTEMA')`, [sys, id.a, id.product, user.cajero]));
    await asApp(tok.gerente!, () => q("UPDATE loan SET status = 'APROBADO', approved_by = $2, approved_at = now(), contract = '{\"rate\": \"0.24\"}' WHERE id = $1", [sys, user.gerente]));
    await asApp(tok.cajero!, () => q("UPDATE loan SET status = 'DESEMBOLSADO', disbursed_at = now(), disbursement_date = current_date, disbursement_account_id = $2 WHERE id = $1", [sys, id.general]));
    await expect(annul(sys, 'Fecha de entrega equivocada')).rejects.toThrow(/Solo se anula un préstamo de carga histórica/);
  });
});

describe('tabla real: fila cuyos pagos se anularon (0009)', () => {
  it('se borra solo si todos sus pagos se anularon, y nunca una fila importada con pagos', async () => {
    const loan = randomUUID();
    await asOwner(async () => {
      await q(`INSERT INTO loan (id, number, member_id, product_version_id, product_code, status, principal, installments, purpose, requested_at, origin, disbursed_at, disbursement_date)
        VALUES ($1, 'PR-2026-008803', $2, $3, 'NORMAL', 'DESEMBOLSADO', 1000, 2, 'Prueba', now(), 'IMPORTADO', now(), current_date)`, [loan, id.a, id.product]);
      await q(`INSERT INTO loan_ledger_line (loan_id, n, due_date, opening, interest, paid, capital, closing, source) VALUES
        ($1, 1, current_date, 1000, 20, 100, 80, 920, 'IMPORTADO'), ($1, 2, current_date + 30, 920, 18.4, 300, 281.6, 638.4, 'SISTEMA'),
        ($1, 3, current_date + 60, 638.4, 12.77, 50, 37.23, 601.17, 'SISTEMA')`, [loan]);
    });
    /** Un pago con su recibo en la fila `n`; con `reverse`, el recibo se anula (reverso espejo) y el pago queda anulado. */
    const payment = async (n: number, amount: string, reverse: boolean) => asApp(tok.gerente!, async () => {
      const e = await entry([['TESORERIA:GENERAL', amount, '0'], ['CARTERA_CREDITOS', '0', amount]]);
      const receipt = randomUUID();
      await q("INSERT INTO receipt (id, folio, member_id, business_date, account_id, method, total, created_by, command_id, journal_entry_id) VALUES ($1, $2, $3, current_date, $4, 'DEPOSITO', $5, 'gerente', gen_random_uuid(), $6)",
        [receipt, nextFolio(), id.a, id.general, amount, e]);
      await q("INSERT INTO receipt_allocation (receipt_id, line_no, component, amount, loan_id, period) VALUES ($1, 1, 'CAPITAL', $2, $3, $4)", [receipt, amount, loan, n]);
      const pay = randomUUID();
      await q('INSERT INTO loan_payment (id, loan_id, ledger_n, pay_date, amount, receipt_id) VALUES ($1, $2, $3, current_date, $4, $5)', [pay, loan, n, amount, receipt]);
      if (reverse) {
        const rev = await entry([['TESORERIA:GENERAL', '0', amount], ['CARTERA_CREDITOS', amount, '0']], { reverses: e, reason: 'Reasignar a la cuota de la cooperativa' });
        await q('INSERT INTO receipt_reversal (receipt_id, reason, reversed_by, journal_entry_id) VALUES ($1, $2, $3, $4)', [receipt, 'Reasignar a la cuota de la cooperativa', user.gerente, rev]);
        await q('UPDATE loan_payment SET reversal_receipt_id = $1 WHERE id = $2', [receipt, pay]);
      }
    });
    const del = (n: number) => asApp(tok.gerente!, () => q('DELETE FROM loan_ledger_line WHERE loan_id = $1 AND n = $2', [loan, n]));
    await payment(2, '300.00', true);
    // La fila 3 tiene un monto pagado sin pagos registrados: no se borra.
    await expect(del(3)).rejects.toThrow(/pagos que no se anularon/);
    await payment(3, '50.00', false);
    await expect(del(3)).rejects.toThrow(/pagos vigentes/);
    await expect(del(2)).rejects.toThrow(/pagos vigentes/);
    await payment(3, '50.00', true);
  });

  it('una fila del sistema con todos sus pagos anulados sí se borra; una importada con pagos, no', async () => {
    const loan = randomUUID();
    await asOwner(async () => {
      await q(`INSERT INTO loan (id, number, member_id, product_version_id, product_code, status, principal, installments, purpose, requested_at, origin, disbursed_at, disbursement_date)
        VALUES ($1, 'PR-2026-008804', $2, $3, 'NORMAL', 'DESEMBOLSADO', 1000, 2, 'Prueba', now(), 'IMPORTADO', now(), current_date)`, [loan, id.a, id.product]);
      await q(`INSERT INTO loan_ledger_line (loan_id, n, due_date, opening, interest, paid, capital, closing, source) VALUES
        ($1, 1, current_date, 1000, 20, 100, 80, 920, 'IMPORTADO'), ($1, 2, current_date + 30, 920, 18.4, 300, 281.6, 638.4, 'SISTEMA')`, [loan]);
    });
    const reversedPayment = async (n: number, amount: string) => asApp(tok.gerente!, async () => {
      const e = await entry([['TESORERIA:GENERAL', amount, '0'], ['CARTERA_CREDITOS', '0', amount]]);
      const receipt = randomUUID();
      await q("INSERT INTO receipt (id, folio, member_id, business_date, account_id, method, total, created_by, command_id, journal_entry_id) VALUES ($1, $2, $3, current_date, $4, 'DEPOSITO', $5, 'gerente', gen_random_uuid(), $6)",
        [receipt, nextFolio(), id.a, id.general, amount, e]);
      await q("INSERT INTO receipt_allocation (receipt_id, line_no, component, amount, loan_id, period) VALUES ($1, 1, 'CAPITAL', $2, $3, $4)", [receipt, amount, loan, n]);
      const pay = randomUUID();
      await q('INSERT INTO loan_payment (id, loan_id, ledger_n, pay_date, amount, receipt_id) VALUES ($1, $2, $3, current_date, $4, $5)', [pay, loan, n, amount, receipt]);
      const rev = await entry([['TESORERIA:GENERAL', '0', amount], ['CARTERA_CREDITOS', amount, '0']], { reverses: e, reason: 'Reasignar a la cuota de la cooperativa' });
      await q('INSERT INTO receipt_reversal (receipt_id, reason, reversed_by, journal_entry_id) VALUES ($1, $2, $3, $4)', [receipt, 'Reasignar a la cuota de la cooperativa', user.gerente, rev]);
      await q('UPDATE loan_payment SET reversal_receipt_id = $1 WHERE id = $2', [receipt, pay]);
    });
    await reversedPayment(2, '300.00');
    await reversedPayment(1, '100.00');
    await asApp(tok.gerente!, () => q('DELETE FROM loan_ledger_line WHERE loan_id = $1 AND n = 2', [loan]));
    await expect(asApp(tok.gerente!, () => q('DELETE FROM loan_ledger_line WHERE loan_id = $1 AND n = 1', [loan]))).rejects.toThrow(/pagos que no se anularon/);
    expect(await q<Row>("SELECT op FROM row_history WHERE table_name = 'loan_ledger_line' AND row_pk = $1", [`${loan}#2`])).toEqual([{ op: 'D' }]);
  });
});

describe('peticiones de préstamo desde el portal (0011)', () => {
  const petition = (rid: string, o: { member?: string; by?: string; amount?: string; code?: string } = {}) => q(
    `INSERT INTO loan_request (id, member_id, product_version_id, product_code, amount, installments, purpose, requested_by)
     VALUES ($1, $2, $3, $4::codigo_producto, $5, 12, 'Arreglar el techo', $6)`, [rid, o.member ?? id.a, id.product, o.code ?? 'NORMAL', o.amount ?? '8000', o.by ?? user.socioA]);
  const loan = (lid: string, number: string, requester: string, principal = '8000') => q(
    `INSERT INTO loan (id, number, member_id, product_version_id, product_code, status, principal, installments, purpose, requested_at, requested_by, origin)
     VALUES ($1, $2, $3, $4, 'NORMAL', 'SOLICITADO', $5, 12, 'Arreglar el techo', now(), $6, 'SISTEMA')`, [lid, number, id.a, id.product, principal, requester]);
  const decide = (rid: string, o: { status?: string; reason?: string; loan?: string | null; by?: string } = {}) => q(
    'INSERT INTO loan_request_decision (request_id, status, reason, loan_id, decided_by) VALUES ($1, $2, $3, $4, $5)',
    [rid, o.status ?? 'REGISTRADA', o.reason ?? '', o.loan ?? null, o.by ?? user.gerente]);

  it('solo el propio socio pide, a su nombre; el personal no', async () => {
    await asApp(tok.socioB!, () => petition(randomUUID(), { member: id.b, by: user.socioB }));
    // Con la sesión de otro socio, o del personal: RLS.
    await expect(asApp(tok.socioA!, () => petition(randomUUID(), { member: id.b, by: user.socioB }))).rejects.toThrow(/row-level security/);
    await expect(asApp(tok.gerente!, () => petition(randomUUID(), { member: id.b, by: user.socioB }))).rejects.toThrow(/row-level security/);
    // Quien pide es la cuenta de socio del propio afiliado, con el producto de esa versión (ni el propietario lo salta).
    await expect(asApp(tok.socioA!, () => petition(randomUUID(), { member: id.b }))).rejects.toThrow(/cuenta de socio del propio afiliado/);
    await expect(asOwner(() => petition(randomUUID(), { by: user.cajero }))).rejects.toThrow(/cuenta de socio del propio afiliado/);
    await expect(asOwner(() => petition(randomUUID(), { code: 'INVALIDO' }))).rejects.toThrow(/producto de esa versión/);
    // El otro socio no la ve; el personal sí.
    expect(await asApp(tok.socioA!, () => count('loan_request'))).toBe(0);
    expect(await asApp(tok.gerente!, () => count('loan_request'))).toBe(1);
  });

  it('el préstamo queda a nombre de quien lo registra, salvo que lo respalde una petición abierta del socio', async () => {
    // Nadie registra un préstamo a nombre de otra persona para aprobárselo después.
    await expect(asApp(tok.cajero!, () => loan(randomUUID(), 'PR-2026-001101', user.gerente!))).rejects.toThrow(/a nombre de quien lo registra/);
    const rid = randomUUID();
    await asApp(tok.socioA!, () => petition(rid, { amount: '8000' }));
    // Por más de lo pedido, no.
    await expect(asApp(tok.cajero!, () => loan(randomUUID(), 'PR-2026-001102', user.socioA!, '9000'))).rejects.toThrow(/a nombre de quien lo registra/);
    const lid = randomUUID();
    await asApp(tok.cajero!, async () => { await loan(lid, 'PR-2026-001103', user.socioA!, '7000'); await decide(rid, { loan: lid, by: user.cajero }); });
    // Decidida la petición, ya no respalda otro préstamo.
    await expect(asApp(tok.cajero!, () => loan(randomUUID(), 'PR-2026-001104', user.socioA!, '1000'))).rejects.toThrow(/a nombre de quien lo registra/);
    // El solicitante no se cambia después.
    await expect(asApp(tok.gerente!, () => q('UPDATE loan SET requested_by = $2 WHERE id = $1', [lid, user.gerente]))).rejects.toThrow(/no se cambia/);
    // La misma cuenta que lo registró lo aprueba: el solicitante es el socio.
    await asApp(tok.gerente!, () => q('INSERT INTO loan_approval (loan_id, approver) VALUES ($1, $2)', [lid, user.gerente]));
  });

  it('la decisión corresponde a la petición, es una sola y no se cambia', async () => {
    const rid = randomUUID();
    await asApp(tok.socioA!, () => petition(rid, { amount: '5000' }));
    // El préstamo de la decisión debe ser el que respalda la petición (este es de gerencia y por otro monto).
    const other = randomUUID();
    await asApp(tok.gerente!, () => loan(other, 'PR-2026-001110', user.gerente!, '4000'));
    await expect(asApp(tok.gerente!, () => decide(rid, { loan: other }))).rejects.toThrow(/no corresponde a la petición/);
    // Registrada sin préstamo, o rechazada sin motivo: no.
    await expect(asApp(tok.gerente!, () => decide(rid))).rejects.toThrow(/registrada_con_prestamo/);
    await expect(asApp(tok.gerente!, () => decide(rid, { status: 'RECHAZADA', reason: ' ' }))).rejects.toThrow(/rechazada_con_motivo/);
    // A nombre de otra persona, o desde un producto que no opera: RLS.
    await expect(asApp(tok.gerente!, () => decide(rid, { status: 'RECHAZADA', reason: 'Sin garantía', by: user.cajero }))).rejects.toThrow(/row-level security/);
    const spin = await asOwner(async () => session(await newUser('peticion.spinoff', 'OPERADOR', { scope: [] })));
    await expect(asApp(spin, async () => decide(rid, { status: 'RECHAZADA', reason: 'Sin garantía', by: (await q<{ u: string }>('SELECT ctx_user_id()::text AS u'))[0]!.u })))
      .rejects.toThrow(/row-level security/);
    await asApp(tok.gerente!, () => decide(rid, { status: 'RECHAZADA', reason: 'Sin garantía suficiente' }));
    await expect(asApp(tok.gerente!, () => decide(rid, { status: 'RECHAZADA', reason: 'Otra vez' }))).rejects.toThrow(/duplicate key|unique/);
    // La aplicación no tiene permiso de cambiarla, y ni el propietario puede: solo inserción.
    await expect(asApp(tok.gerente!, () => q("UPDATE loan_request_decision SET reason = 'Cambiado' WHERE request_id = $1", [rid]))).rejects.toThrow(/permission denied/);
    await expect(asOwner(() => q("UPDATE loan_request_decision SET reason = 'Cambiado' WHERE request_id = $1", [rid]))).rejects.toThrow(/solo admite inserciones/);
    await expect(asOwner(() => q("UPDATE loan_request SET amount = 1 WHERE id = $1", [rid]))).rejects.toThrow(/solo admite inserciones/);
    // El socio ve su petición y la decisión.
    expect(await asApp(tok.socioA!, () => q<Row>('SELECT reason FROM loan_request_decision WHERE request_id = $1', [rid]))).toEqual([{ reason: 'Sin garantía suficiente' }]);
  });
});

describe('rol del respaldo nocturno (0012)', () => {
  /** Como el login del respaldo (pg_dump): sin contexto de sesión y con row_security apagado, como lo hace pg_dump. */
  async function asBackup<T>(role: string, fn: () => Promise<T>): Promise<T> {
    await exec('BEGIN');
    try {
      await exec(`SET LOCAL ROLE ${role}`);
      await exec('SET LOCAL row_security = off');
      return await fn();
    } finally {
      await exec('ROLLBACK').catch(() => undefined);
    }
  }

  beforeAll(async () => {
    await ensureBackupLogin({ exec, query: q });
    if (process.env.SCHEMA_TEST_NEON === '1') await exec(`GRANT ${BACKUP_LOGIN}, coopasaportes_respaldo TO CURRENT_USER WITH INHERIT FALSE, SET TRUE`);
  });

  it('el grupo no entra ni salta RLS; el login salta RLS, es de solo lectura y admite 2 conexiones', async () => {
    expect(await q<Row>("SELECT rolcanlogin, rolbypassrls, rolsuper, rolcreaterole FROM pg_roles WHERE rolname = 'coopasaportes_respaldo'"))
      .toEqual([{ rolcanlogin: false, rolbypassrls: false, rolsuper: false, rolcreaterole: false }]);
    const [l] = await q<Row>('SELECT rolcanlogin, rolbypassrls, rolsuper, rolcreaterole, rolconnlimit, rolconfig FROM pg_roles WHERE rolname = $1', [BACKUP_LOGIN]);
    expect(l).toMatchObject({ rolcanlogin: true, rolbypassrls: true, rolsuper: false, rolcreaterole: false, rolconnlimit: 2 });
    expect(l!.rolconfig).toContain('default_transaction_read_only=on');
  });

  it('lee todas las tablas (también sesiones y bitácora) y verifica la cadena', async () => {
    const sinPermiso = await q<Row>(`SELECT tablename FROM pg_tables WHERE schemaname = 'coopasaportes'
      AND NOT has_table_privilege('coopasaportes_respaldo', format('%I.%I', schemaname, tablename), 'SELECT')`);
    expect(sinPermiso).toEqual([]);
    const [r] = await asBackup(BACKUP_LOGIN, () => q<Row>(`SELECT (SELECT count(*) FROM member)::int AS socios, (SELECT count(*) FROM user_session)::int AS sesiones,
      (SELECT count(*) FROM public.coopasaportes_schema_migrations)::int AS migraciones, (SELECT count(*) FROM audit_verify())::int AS problemas`));
    expect(r!.socios).toBeGreaterThanOrEqual(2);
    expect(r!.sesiones).toBeGreaterThan(0);
    expect(r!.migraciones).toBeGreaterThanOrEqual(12);
    // Puede verificarla (una prueba anterior la altera a propósito, así que aquí no se espera cero).
    expect(Number.isInteger(r!.problemas)).toBe(true);
  });

  it('sin BYPASSRLS (solo el grupo) pg_dump no podría copiar: RLS lo detiene', async () => {
    await expect(asBackup('coopasaportes_respaldo', () => q('SELECT count(*) FROM member'))).rejects.toThrow(/row-level security/);
  });

  it('no inserta, no cambia, no borra ni abre sesiones', async () => {
    await expect(asBackup(BACKUP_LOGIN, () => q("UPDATE member SET first_names = 'X'"))).rejects.toThrow(/permission denied/);
    await expect(asBackup(BACKUP_LOGIN, () => q('DELETE FROM audit_log'))).rejects.toThrow(/permission denied/);
    await expect(asBackup(BACKUP_LOGIN, () => q("INSERT INTO event (id, type, actor, business_date) VALUES (gen_random_uuid(), 'x', 'x', current_date)"))).rejects.toThrow(/permission denied/);
    await expect(asBackup(BACKUP_LOGIN, () => q('TRUNCATE receipt'))).rejects.toThrow(/permission denied/);
    await expect(asBackup(BACKUP_LOGIN, () => q('CREATE TABLE coopasaportes.intrusa (x int)'))).rejects.toThrow(/permission denied/);
    await expect(asBackup(BACKUP_LOGIN, () => q("SELECT session_create(gen_random_uuid(), true, '127.0.0.1', 'x')"))).rejects.toThrow(/permission denied/);
  });
});

describe('sobrante de pago a favor de la cooperativa (0013)', () => {
  /** Recibo de un préstamo con su asiento: líneas [componente, monto, con préstamo]. */
  const cobro = (loan: string, total: string, lines: [string, string, boolean][]) => asApp(tok.gerente!, async () => {
    const capital = lines.filter(([c]) => c === 'CAPITAL').reduce((s, [, a]) => s + Number(a), 0).toFixed(2);
    const sobrante = lines.filter(([c]) => c === 'SURPLUS').reduce((s, [, a]) => s + Number(a), 0).toFixed(2);
    const je = await entry([['TESORERIA:GENERAL', total, '0'], ['CARTERA_CREDITOS', '0', capital], ['INGRESO_SOBRANTES_DE_PAGO', '0', sobrante]]);
    const receipt = randomUUID();
    await q("INSERT INTO receipt (id, folio, member_id, business_date, account_id, method, total, created_by, command_id, journal_entry_id) VALUES ($1, $2, $3, current_date, $4, 'EFECTIVO', $5, 'gerente', gen_random_uuid(), $6)",
      [receipt, nextFolio(), id.a, id.general, total, je]);
    let n = 0;
    for (const [component, amount, withLoan] of lines) {
      await q('INSERT INTO receipt_allocation (receipt_id, line_no, component, amount, loan_id) VALUES ($1, $2, $3, $4, $5)', [receipt, ++n, component, amount, withLoan ? loan : null]);
    }
    return je;
  });

  it('solo menos de L 1.00, ligado al préstamo, y va a su cuenta de ingreso', async () => {
    const loan = randomUUID();
    await asOwner(() => q(`INSERT INTO loan (id, number, member_id, product_version_id, product_code, status, principal, installments, purpose, requested_at, origin, disbursed_at, disbursement_date)
      VALUES ($1, 'PR-2026-001301', $2, $3, 'NORMAL', 'DESEMBOLSADO', 1500, 3, 'Prueba', now(), 'IMPORTADO', now(), current_date)`, [loan, id.a, id.product]));
    expect(await q<Row>("SELECT kind FROM ledger_account WHERE code = 'INGRESO_SOBRANTES_DE_PAGO'")).toEqual([{ kind: 'INGRESO' }]);

    // Debe L 484.60 y entrega L 485.00: los 40 centavos quedan a favor de la cooperativa.
    const je = await cobro(loan, '485.00', [['CAPITAL', '484.60', true], ['SURPLUS', '0.40', true]]);
    expect(await q<Row>("SELECT credit FROM journal_line WHERE entry_id = $1 AND account = 'INGRESO_SOBRANTES_DE_PAGO'", [je])).toEqual([{ credit: '0.40' }]);

    // Un peso o más no es sobrante (sería un error de digitación), ni aunque cuadre el recibo.
    await expect(cobro(loan, '485.60', [['CAPITAL', '484.60', true], ['SURPLUS', '1.00', true]])).rejects.toThrow(/sobrante_de_prestamo/);
    // Siempre ligado al préstamo que se canceló.
    await expect(cobro(loan, '485.00', [['CAPITAL', '484.60', true], ['SURPLUS', '0.40', false]])).rejects.toThrow(/sobrante_de_prestamo/);
  });

  it('excedente histórico (0014): con la cuota pasa de L 1.00, solo en un préstamo anterior al sistema y solo gerencia', async () => {
    const mk = async (n: string, origin: string) => {
      const loan = randomUUID();
      await asOwner(() => q(`INSERT INTO loan (id, number, member_id, product_version_id, product_code, status, principal, installments, purpose, requested_at, origin, disbursed_at, disbursement_date, disbursement_account_id)
        VALUES ($1, $2, $3, $4, 'NORMAL', $7, 1500, 3, 'Prueba', now(), $5, $8, $9, $6)`,
        [loan, n, id.a, id.product, origin, origin === 'IMPORTADO' ? id.general : null, origin === 'IMPORTADO' ? 'DESEMBOLSADO' : 'SOLICITADO', origin === 'IMPORTADO' ? new Date().toISOString() : null, origin === 'IMPORTADO' ? new Date().toISOString().slice(0, 10) : null]));
      return loan;
    };
    const hist = await mk('PR-2026-001401', 'IMPORTADO');
    const cobroCuota = (loan: string, token: string) => asApp(token, async () => {
      const je = await entry([['TESORERIA:GENERAL', '784.00', '0'], ['CARTERA_CREDITOS', '0', '715.02'], ['INGRESO_SOBRANTES_DE_PAGO', '0', '68.98']]);
      const receipt = randomUUID();
      await q("INSERT INTO receipt (id, folio, member_id, business_date, account_id, method, total, created_by, command_id, journal_entry_id) VALUES ($1, $2, $3, current_date, $4, 'EFECTIVO', '784.00', 'gerente', gen_random_uuid(), $5)",
        [receipt, nextFolio(), id.a, id.general, je]);
      await q("INSERT INTO receipt_allocation (receipt_id, line_no, component, amount, loan_id, period) VALUES ($1, 1, 'CAPITAL', '715.02', $2, 7)", [receipt, loan]);
      await q("INSERT INTO receipt_allocation (receipt_id, line_no, component, amount, loan_id, period) VALUES ($1, 2, 'SURPLUS', '68.98', $2, 7)", [receipt, loan]);
    });
    await cobroCuota(hist, tok.gerente!);
    // Préstamo colocado por el sistema: no.
    await expect(cobroCuota(await mk('PR-2026-001402', 'SISTEMA'), tok.gerente!)).rejects.toThrow(/sobrante_historico: un sobrante con cuota solo/);
    // Caja: no, aunque el préstamo sea histórico.
    await expect(cobroCuota(hist, tok.cajero!)).rejects.toThrow(/sobrante_historico: solo gerencia|permission denied|row-level security/);
    // Sin la cuota sigue la regla de 0013.
    await expect(cobro(hist, '785.00', [['CAPITAL', '715.02', true], ['SURPLUS', '69.98', true]])).rejects.toThrow(/sobrante_de_prestamo/);
  });
});

describe('préstamo entregado por partes (0015)', () => {
  /** Préstamo del sistema aprobado por L 1,500 y desembolsado hoy desde la Cuenta General (sin entregas todavía). */
  async function disbursed(number: string): Promise<string> {
    const loan = randomUUID();
    await asApp(tok.cajero!, () => q(`INSERT INTO loan (id, number, member_id, product_version_id, product_code, status, principal, installments, purpose, requested_at, requested_by, origin)
      VALUES ($1, $2, $3, $4, 'NORMAL', 'SOLICITADO', 1500, 6, 'Prueba', now(), $5, 'SISTEMA')`, [loan, number, id.a, id.product, user.cajero]));
    await asApp(tok.gerente!, () => q("UPDATE loan SET status = 'APROBADO', approved_by = $2, approved_at = now(), contract = '{\"rate\": \"0.15\"}' WHERE id = $1", [loan, user.gerente]));
    await asApp(tok.cajero!, () => q("UPDATE loan SET status = 'DESEMBOLSADO', disbursed_at = now(), disbursement_date = current_date, disbursement_account_id = $2 WHERE id = $1", [loan, id.general]));
    return loan;
  }
  /** Entrega con su asiento (cartera / Cuenta General), como la sesión indicada. `cartera`: lo que carga el asiento a la cartera. */
  const draw = (token: string, loan: string, seq: number, amount: string, o: { cartera?: string; period?: number; by?: string; account?: string } = {}) => asApp(token, async () => {
    const charged = o.cartera ?? amount;
    const je = await entry([['CARTERA_CREDITOS', charged, '0'], ['TESORERIA:GENERAL', '0', charged]]);
    const d = randomUUID();
    await q(`INSERT INTO loan_draw (id, loan_id, seq, draw_date, period, amount, account_id, journal_entry_id, created_by) VALUES ($1, $2, $3, current_date, $4, $5, $6, $7, $8)`,
      [d, loan, seq, o.period ?? (seq === 1 ? 0 : 1), amount, o.account ?? id.general, je, o.by ?? (token === tok.gerente ? user.gerente : user.cajero)]);
    return { draw: d, entry: je };
  });
  /** Anulación con el asiento espejo de `reverses` (que cargó `amount` a la cartera). */
  const reverse = (token: string, drawId: string, reverses: string, by: string, amount: string) => asApp(token, async () => {
    const je = await entry([['CARTERA_CREDITOS', '0', amount], ['TESORERIA:GENERAL', amount, '0']], { reverses, reason: 'Entrega registrada por error' });
    await q('INSERT INTO loan_draw_reversal (draw_id, reason, reversed_by, journal_entry_id) VALUES ($1, $2, $3, $4)', [drawId, 'Entrega registrada por error', by, je]);
  });
  const carteraSegunRegistros = async (): Promise<number> =>
    Number((await asApp(tok.gerente!, () => q<Row>("SELECT segun_registros::text AS v FROM reconciliation WHERE cuenta = 'CARTERA_CREDITOS'")))[0]!.v);

  it('la primera entrega es el desembolso y por menos de lo aprobado; en orden, sin pasar de lo aprobado y con su asiento', async () => {
    const loan = await disbursed('PR-2026-015001');
    const cartera = await carteraSegunRegistros();
    await expect(draw(tok.cajero!, loan, 1, '1500.00')).rejects.toThrow(/la primera es el desembolso/);
    await expect(draw(tok.cajero!, loan, 1, '600.00', { account: id.caja })).rejects.toThrow(/la primera es el desembolso/);
    await expect(draw(tok.cajero!, loan, 2, '600.00')).rejects.toThrow(/van en orden/);
    // La primera no cae en una cuota; las demás, sí.
    await expect(draw(tok.cajero!, loan, 1, '600.00', { period: 1 })).rejects.toThrow(/primera_es_el_desembolso/);
    const first = await draw(tok.cajero!, loan, 1, '600.00');
    // La conciliación cuenta en la cartera lo entregado, no lo aprobado.
    expect((await carteraSegunRegistros()) - cartera).toBeCloseTo(-900, 2);

    await expect(draw(tok.cajero!, loan, 2, '1000.00')).rejects.toThrow(/no puede pasar de lo aprobado/);
    await expect(draw(tok.cajero!, loan, 2, '500.00', { cartera: '400.00' })).rejects.toThrow(/el asiento debe cargar a la cartera lo entregado/);
    // A nombre de quien la registra (RLS) y solo el personal que escribe.
    await expect(draw(tok.cajero!, loan, 2, '500.00', { by: user.gerente })).rejects.toThrow(/row-level security/);
    await expect(draw(tok.auditor!, loan, 2, '500.00', { by: user.auditor })).rejects.toThrow(/row-level security|permission denied/);
    const second = await draw(tok.cajero!, loan, 2, '500.00');

    // Solo inserción, ni siquiera como propietario.
    await expect(asOwner(() => q('UPDATE loan_draw SET amount = 1 WHERE id = $1', [second.draw]))).rejects.toThrow(/solo admite inserciones/);
    await expect(asOwner(() => q('DELETE FROM loan_draw WHERE id = $1', [first.draw]))).rejects.toThrow(/solo admite inserciones/);

    // El socio ve las entregas de su préstamo; otro socio, no.
    expect((await asApp(tok.socioA!, () => q('SELECT seq FROM loan_draw WHERE loan_id = $1 ORDER BY seq', [loan]))).map((r) => r.seq)).toEqual([1, 2]);
    expect(await asApp(tok.socioB!, () => q('SELECT seq FROM loan_draw WHERE loan_id = $1', [loan]))).toEqual([]);
  });

  it('se anula solo la última entrega, nunca el desembolso, por gerencia y con el asiento espejo; la fila con entrega no se borra', async () => {
    const loan = await disbursed('PR-2026-015002');
    const first = await draw(tok.cajero!, loan, 1, '600.00');
    const second = await draw(tok.cajero!, loan, 2, '300.00', { period: 2 });
    const third = await draw(tok.cajero!, loan, 3, '200.00', { period: 2 });
    await asApp(tok.cajero!, () => q("INSERT INTO loan_ledger_line (loan_id, n, due_date, opening, interest, paid, capital, closing, source, drawn) VALUES ($1, 2, current_date + 30, 600, 9.38, 0, -9.38, 1109.38, 'SISTEMA', 500)", [loan]));

    await expect(reverse(tok.cajero!, third.draw, third.entry, user.cajero!, '200.00')).rejects.toThrow(/solo gerencia|row-level security/);
    await expect(reverse(tok.gerente!, first.draw, first.entry, user.gerente!, '600.00')).rejects.toThrow(/la primera entrega es el desembolso/);
    await expect(reverse(tok.gerente!, second.draw, second.entry, user.gerente!, '300.00')).rejects.toThrow(/solo se anula la última entrega/);
    await expect(reverse(tok.gerente!, third.draw, second.entry, user.gerente!, '300.00')).rejects.toThrow(/espejo/);
    // La fila de la tabla real con entregas vigentes no se borra.
    await expect(asApp(tok.cajero!, () => q('DELETE FROM loan_ledger_line WHERE loan_id = $1 AND n = 2', [loan]))).rejects.toThrow(/tiene una entrega vigente/);

    await reverse(tok.gerente!, third.draw, third.entry, user.gerente!, '200.00');
    // Un asiento se revierte una sola vez y una entrega se anula una sola vez.
    await expect(reverse(tok.gerente!, third.draw, third.entry, user.gerente!, '200.00')).rejects.toThrow(/ya fue revertido|duplicate key|llave duplicada|unique/i);
    // Anulada la última, la anterior pasa a ser la última; anuladas las dos, la fila ya se puede borrar.
    await reverse(tok.gerente!, second.draw, second.entry, user.gerente!, '300.00');
    await asApp(tok.cajero!, () => q('DELETE FROM loan_ledger_line WHERE loan_id = $1 AND n = 2', [loan]));
    // La siguiente entrega lleva el número que sigue.
    await expect(draw(tok.cajero!, loan, 2, '100.00')).rejects.toThrow(/van en orden/);
    await draw(tok.cajero!, loan, 4, '100.00');
  });

  it('dejar de entregar lo que falta: con motivo, a nombre de quien decide, sin vuelta atrás y solo en un préstamo entregado por partes', async () => {
    const full = await disbursed('PR-2026-015003');
    const close = (loan: string, token: string, by: string | null, reason: string | null) => asApp(token, () => q('UPDATE loan SET draws_closed_at = now(), draws_closed_by = $2, draws_closed_reason = $3 WHERE id = $1', [loan, by, reason]));
    await expect(close(full, tok.gerente!, user.gerente!, 'No habrá capital este año')).rejects.toThrow(/solo en un préstamo vigente entregado por partes/);

    const loan = await disbursed('PR-2026-015004');
    await draw(tok.cajero!, loan, 1, '600.00');
    await expect(close(loan, tok.gerente!, user.gerente!, 'corto')).rejects.toThrow(/entregas_cerradas_con_motivo/);
    await expect(close(loan, tok.gerente!, user.cajero!, 'No habrá capital este año')).rejects.toThrow(/a nombre de quien lo decide/);
    await close(loan, tok.gerente!, user.gerente!, 'No habrá capital este año');
    await expect(draw(tok.cajero!, loan, 2, '100.00')).rejects.toThrow(/ya no se entrega lo que faltaba/);
    await expect(asApp(tok.gerente!, () => q('UPDATE loan SET draws_closed_at = NULL, draws_closed_by = NULL, draws_closed_reason = NULL WHERE id = $1', [loan]))).rejects.toThrow(/no se reabre/);
  });
});
