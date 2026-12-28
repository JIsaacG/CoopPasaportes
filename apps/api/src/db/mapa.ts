/**
 * Correspondencia entre los documentos JSON con que trabaja la API (core/repo.ts) y las tablas de PostgreSQL (db/migrations).
 *
 * Lectura: las consultas corren con el contexto de la sesión (RLS), así que la foto solo trae lo que esa persona puede ver;
 * con ella se arman los mismos documentos que antes vivían en GitHub o en disco.
 * Escritura: para cada documento cambiado se calculan las filas de antes y de después y se emite la diferencia (insertar,
 * actualizar con control de revisión, anular o borrar donde la base lo permite). Los datos personales se cifran aquí.
 */
import { createHash, randomUUID } from 'node:crypto';
import { P } from '../core/repo.js';
import { docKey, normalizeKey } from '../handlers/members.js';
import { BLOB_ROOT } from '../store/types.js';
import { m2 } from '../util/money.js';
import { BLIND_PREFIX, type PiiCipher } from './cifrado.js';
import type { SqlClient } from './migrate.js';

type Kind = 'text' | 'int' | 'num' | 'date' | 'ts' | 'json' | 'bool' | 'arr' | 'bytes';
type Row = Record<string, unknown>;
type Rows = Record<string, Row[]>;
type Doc = Record<string, any>;

/** Expresión SQL literal dentro de una fila (p. ej. clock_timestamp() para conservar el orden de inserción). */
class Raw { constructor(readonly sql: string) {} }
const clock = new Raw('clock_timestamp()');

interface Spec {
  t: string;
  pk: string[];
  cols: Record<string, Kind>;
  /** Fase de cada operación: las llaves foráneas y los triggers exigen este orden dentro de la transacción. */
  ins: number;
  upd?: number;
  del?: number;
  /** Qué significa que una fila desaparezca del documento. Sin esto, la base no lo permite y se rechaza aquí. */
  onDelete?: 'delete' | 'reverse' | 'soft';
  /** Tabla con columna `revision`: se actualiza con WHERE revision = la leída. */
  revision?: boolean;
  /** La aplicación escribe la columna pero no la puede leer. */
  writeOnly?: string[];
  /** Columnas que no se insertan (las pone la base). */
  noInsert?: string[];
  /** Columnas que pone la base al insertar (orden de inserción). */
  insertExtra?: Row;
}

const T = (s: Spec): Spec => s;
const S = {
  settings: T({ t: 'settings', pk: ['id'], revision: true, ins: 5, upd: 5, cols: {
    id: 'bool', name: 'text', legal_id: 'text', currency: 'text', timezone: 'text', max_active_members: 'int', contribution_amount: 'num',
    contribution_day: 'int', test_environment: 'bool', require_dual_approval_above: 'num', coop_rules: 'json', banner: 'text', demo_as_of: 'date',
    portal_accounts: 'json' } }),
  app_user: T({ t: 'app_user', pk: ['id'], revision: true, ins: 5, upd: 5, writeOnly: ['password_hash'], noInsert: ['created_at'], cols: {
    id: 'text', username: 'text', display_name: 'text', role: 'text', extra_permissions: 'arr', password_hash: 'text', active: 'bool',
    must_change_password: 'bool', member_id: 'text', created_at: 'ts', product_scope: 'arr' } }),
  product_version: T({ t: 'product_version', pk: ['id'], revision: true, ins: 5, upd: 5, cols: {
    id: 'text', product_code: 'text', version: 'int', name: 'text', description: 'text', status: 'text', effective_from: 'date', currency: 'text',
    annual_nominal_rate: 'num', minimum_principal: 'num', maximum_principal: 'num', minimum_installments: 'int', maximum_installments: 'int',
    repayment_frequency: 'text', amortization_method: 'text', interest_basis: 'text', late_interest: 'json', fees: 'json',
    max_active_loans_per_member: 'int', guarantee_pct_of_contributions: 'num', required_documents: 'arr', campaign: 'json',
    approval_reference: 'text', created_by: 'text', created_at: 'ts', approved_by: 'text' } }),
  // Altas antes de los asientos (crean la cuenta contable TESORERIA:*); cambios después (desactivar exige saldo cero).
  treasury_account: T({ t: 'treasury_account', pk: ['id'], ins: 5, upd: 35, cols: {
    id: 'text', code: 'text', name: 'text', kind: 'text', active: 'bool', opening_balance: 'num' } }),
  member: T({ t: 'member', pk: ['id'], revision: true, ins: 10, upd: 10, cols: {
    id: 'text', code: 'text', kind: 'text', status: 'text', status_reason: 'text', first_names: 'text', last_names: 'text', doc_type: 'text',
    doc_key: 'text', doc_last4: 'text', rtn_key: 'text', nationality: 'text', occupation: 'text', department: 'text', municipality: 'text',
    join_date: 'date', resolution_ref: 'text', notes: 'text', synthetic: 'bool', created_by: 'text', created_at: 'ts', updated_at: 'ts' } }),
  // En el documento van en claro; se cifran al escribir (encodePii) y se descifran al leer.
  member_pii: T({ t: 'member_pii', pk: ['member_id'], ins: 11, upd: 11, cols: {
    member_id: 'text', doc_number: 'text', rtn: 'text', birth_date: 'text', address: 'text', phone: 'text', phone_alt: 'text', email: 'text',
    workplace: 'text', declared_income: 'text', reference_name: 'text', reference_phone: 'text', reference_relation: 'text' } }),
  member_document: T({ t: 'member_document', pk: ['id'], ins: 12, del: 11, onDelete: 'soft', cols: {
    id: 'text', member_id: 'text', kind: 'text', object_key: 'text', content_type: 'text', size_bytes: 'int', uploaded_at: 'ts', uploaded_by: 'text' } }),
  event: T({ t: 'event', pk: ['id'], ins: 20, cols: {
    id: 'text', type: 'text', actor: 'text', actor_user_id: 'text', at: 'ts', business_date: 'date', prev_rev: 'text', payload_hash: 'text', idempotency_key: 'text' } }),
  journal_entry: T({ t: 'journal_entry', pk: ['id'], ins: 30, insertExtra: { created_at: clock }, cols: {
    id: 'text', entry_date: 'date', event_id: 'text', description: 'text', reverses_entry_id: 'text', reversal_reason: 'text' } }),
  journal_line: T({ t: 'journal_line', pk: ['entry_id', 'line_no'], ins: 31, cols: {
    entry_id: 'text', line_no: 'int', account: 'text', debit: 'num', credit: 'num', memo: 'text' } }),
  counter: T({ t: 'counter', pk: ['name'], ins: 40, upd: 40, cols: { name: 'text', value: 'int' } }),
  contribution_obligation: T({ t: 'contribution_obligation', pk: ['id'], ins: 45, upd: 45, cols: {
    id: 'text', member_id: 'text', period: 'text', due_date: 'date', expected: 'num', paid: 'num', status: 'text' } }),
  // Préstamo nuevo antes de sus filas; cambios del préstamo después de los recibos (reabrir uno pagado exige su reverso).
  loan: T({ t: 'loan', pk: ['id'], revision: true, ins: 50, upd: 70, cols: {
    id: 'text', number: 'text', member_id: 'text', guarantor_member_id: 'text', product_version_id: 'text', product_code: 'text', status: 'text',
    principal: 'num', installments: 'int', purpose: 'text', requested_at: 'ts', requested_by: 'text', approved_by: 'text', approved_at: 'ts',
    decision_reason: 'text', disbursed_at: 'ts', disbursement_date: 'date', disbursement_account_id: 'text', contract: 'json',
    paid_capital: 'num', paid_interest: 'num', paid_fees: 'num', paid_late: 'num', guarantee_reserved: 'num', accrual: 'json', request: 'json',
    origin: 'text', closed_at: 'ts', closed_reason: 'text', refinanced_by: 'text', import_meta: 'json',
    draws_closed_at: 'ts', draws_closed_by: 'text', draws_closed_reason: 'text' } }),
  // El plan se reemplaza antes de que el préstamo pase a desembolsado (después la base lo congela).
  loan_schedule_row: T({ t: 'loan_schedule_row', pk: ['loan_id', 'n'], ins: 52, upd: 52, del: 51, onDelete: 'delete', cols: {
    loan_id: 'text', n: 'int', due_date: 'date', opening_balance: 'num', capital: 'num', interest: 'num', fees: 'num', payment: 'num', closing_balance: 'num' } }),
  loan_ledger_line: T({ t: 'loan_ledger_line', pk: ['loan_id', 'n'], ins: 52, upd: 52, del: 75, onDelete: 'delete', cols: {
    loan_id: 'text', n: 'int', due_date: 'date', opening: 'num', interest: 'num', paid: 'num', capital: 'num', closing: 'num', note: 'text', source: 'text',
    drawn: 'num' } }),
  loan_approval: T({ t: 'loan_approval', pk: ['loan_id', 'approver'], ins: 52, cols: { loan_id: 'text', approver: 'text' } }),
  loan_exception: T({ t: 'loan_exception', pk: ['loan_id', 'seq'], ins: 52, cols: { loan_id: 'text', seq: 'int', rule: 'text', reason: 'text', approver: 'text' } }),
  loan_refinance: T({ t: 'loan_refinance', pk: ['loan_id', 'refinanced_loan_id'], ins: 52, cols: {
    loan_id: 'text', refinanced_loan_id: 'text', number: 'text', amount: 'num' } }),
  closing: T({ t: 'closing', pk: ['id'], ins: 55, upd: 55, cols: {
    id: 'text', label: 'text', period_start: 'date', period_end: 'date', monthly_rate: 'num', status: 'text', income: 'json', expenses: 'json',
    utility: 'num', theoretical_total: 'num', factor: 'num', distributed: 'num', surplus: 'num', source: 'text', confirmed_at: 'ts',
    confirmed_by: 'text', official: 'json' } }),
  closing_row: T({ t: 'closing_row', pk: ['closing_id', 'member_id'], ins: 56, upd: 56, cols: {
    closing_id: 'text', member_id: 'text', opening: 'num', deposits: 'num', withdrawals: 'num', theoretical: 'num', adjusted: 'num', official: 'num', detail: 'json' } }),
  receipt: T({ t: 'receipt', pk: ['id'], ins: 60, cols: {
    id: 'text', folio: 'text', member_id: 'text', business_date: 'date', account_id: 'text', method: 'text', external_ref: 'text', total: 'num',
    created_by: 'text', created_at: 'ts', command_id: 'text', journal_entry_id: 'text', revision_ref: 'text' } }),
  receipt_allocation: T({ t: 'receipt_allocation', pk: ['receipt_id', 'line_no'], ins: 61, cols: {
    receipt_id: 'text', line_no: 'int', component: 'text', amount: 'num', loan_id: 'text', obligation_id: 'text', period: 'int' } }),
  receipt_proof: T({ t: 'receipt_proof', pk: ['receipt_id'], ins: 61, cols: {
    receipt_id: 'text', object_key: 'text', content_type: 'text', size_bytes: 'int', uploaded_at: 'ts', uploaded_by: 'text' } }),
  receipt_proof_pending: T({ t: 'receipt_proof_pending', pk: ['receipt_id'], ins: 61, cols: {
    receipt_id: 'text', reason: 'text', marked_by: 'text', marked_at: 'ts' } }),
  receipt_reversal: T({ t: 'receipt_reversal', pk: ['receipt_id'], ins: 65, cols: {
    receipt_id: 'text', reason: 'text', reversed_by: 'text', reversed_at: 'ts', journal_entry_id: 'text' } }),
  // Pago reportado desde el portal (después del préstamo y la obligación que cita) y su decisión (después del recibo y su comprobante).
  payment_report: T({ t: 'payment_report', pk: ['id'], ins: 62, cols: {
    id: 'text', member_id: 'text', kind: 'text', product_code: 'text', loan_id: 'text', obligation_id: 'text', amount: 'num', deposit_date: 'date',
    reference: 'text', note: 'text', object_key: 'text', content_type: 'text', size_bytes: 'int', reported_by: 'text', reported_at: 'ts' } }),
  payment_report_decision: T({ t: 'payment_report_decision', pk: ['report_id'], ins: 63, cols: {
    report_id: 'text', status: 'text', reason: 'text', receipt_id: 'text', object_key: 'text', decided_by: 'text', decided_at: 'ts' } }),
  // Petición de préstamo del portal (antes del préstamo que la registra) y su decisión (después del préstamo).
  loan_request: T({ t: 'loan_request', pk: ['id'], ins: 46, cols: {
    id: 'text', member_id: 'text', product_version_id: 'text', product_code: 'text', amount: 'num', installments: 'int', purpose: 'text', note: 'text',
    requested_by: 'text', requested_at: 'ts' } }),
  loan_request_decision: T({ t: 'loan_request_decision', pk: ['request_id'], ins: 53, cols: {
    request_id: 'text', status: 'text', reason: 'text', loan_id: 'text', decided_by: 'text', decided_at: 'ts' } }),
  loan_payment: T({ t: 'loan_payment', pk: ['id'], ins: 72, del: 72, onDelete: 'reverse', insertExtra: { created_at: clock }, cols: {
    id: 'text', loan_id: 'text', ledger_n: 'int', pay_date: 'date', amount: 'num', ref: 'text', receipt_id: 'text' } }),
  // Préstamo entregado por partes (0015): cada entrega después de que el préstamo queda desembolsado y de su asiento; su
  // anulación antes de borrar las filas de la tabla real que quedan sin entrega (75). Solo inserción.
  loan_draw: T({ t: 'loan_draw', pk: ['id'], ins: 73, cols: {
    id: 'text', loan_id: 'text', seq: 'int', draw_date: 'date', period: 'int', amount: 'num', interest: 'num', account_id: 'text',
    journal_entry_id: 'text', created_by: 'text', created_at: 'ts' } }),
  loan_draw_reversal: T({ t: 'loan_draw_reversal', pk: ['draw_id'], ins: 74, cols: {
    draw_id: 'text', reason: 'text', reversed_by: 'text', reversed_at: 'ts', journal_entry_id: 'text' } }),
  savings_move: T({ t: 'savings_move', pk: ['id'], ins: 80, del: 80, onDelete: 'reverse', insertExtra: { created_at: clock }, cols: {
    id: 'text', member_id: 'text', move_date: 'date', kind: 'text', amount: 'num', note: 'text', ref: 'text', source: 'text', closing_id: 'text',
    receipt_id: 'text', command_id: 'text' } }),
  idempotency_key: T({ t: 'idempotency_key', pk: ['scope'], ins: 90, cols: {
    scope: 'text', user_id: 'text', command: 'text', request_hash: 'text', command_id: 'text', committed_at: 'ts', response: 'json' } }),
  audit_log: T({ t: 'audit_log', pk: ['id'], ins: 90, cols: {
    id: 'text', at: 'ts', actor: 'text', action: 'text', entity: 'text', entity_id: 'text', correlation_id: 'text', detail: 'json' } }),
  aux_document: T({ t: 'aux_document', pk: ['path'], ins: 90, upd: 90, cols: { path: 'text', content: 'json' } })};
const PII_FIELDS = ['doc_number', 'rtn', 'birth_date', 'address', 'phone', 'phone_alt', 'email', 'workplace', 'declared_income', 'reference_name', 'reference_phone', 'reference_relation'] as const;
const PII_NULLABLE = new Set<string>(['rtn', 'birth_date', 'declared_income']);
const DISBURSED = new Set(['DESEMBOLSADO', 'CANCELADO_POR_PAGO']);

/* ───────── Lectura ───────── */

function selectExpr(col: string, kind: Kind): string {
  switch (kind) {
    case 'ts': return `to_char(${col} AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS ${col}`;
    case 'int': return `${col}::int AS ${col}`;
    case 'arr': return `${col}::text[] AS ${col}`;
    case 'json': case 'bool': case 'bytes': return col;
    default: return `${col}::text AS ${col}`;
  }
}
async function selectAll(db: SqlClient, s: Spec, tail = '', extra: string[] = []): Promise<Row[]> {
  const cols = Object.entries(s.cols).filter(([c]) => !s.writeOnly?.includes(c)).map(([c, k]) => selectExpr(c, k));
  if (s.revision) cols.push('revision::int AS revision');
  return db.query<Row>(`SELECT ${[...cols, ...extra].join(', ')} FROM coopasaportes.${s.t} ${tail}`);
}

interface PayRow { id: string; n: number; date: string; amount: string; ref: string; receipt_id: string | null }
interface DocRow { id: string; kind: string; path: string; uploaded_at: string }

/** Foto de lo que la sesión puede ver, en forma de documentos, más lo necesario para escribir la diferencia después. */
export interface Loaded {
  files: Map<string, string>;
  version: string;
  revisions: Map<string, number>;
  payments: Map<string, PayRow[]>;
  memberDocs: Map<string, DocRow[]>;
  /** Afiliados cuyos datos personales esta sesión no puede ver: no se tocan al escribir. */
  hiddenPii: Set<string>;
}

const json = (v: unknown): string => `${JSON.stringify(v, null, 2)}\n`;
const monthOf = (iso: string): string => iso.slice(0, 7);
const group = <K, V>(list: V[], key: (v: V) => K): Map<K, V[]> => {
  const out = new Map<K, V[]>();
  for (const v of list) { const k = key(v); const g = out.get(k); if (g) g.push(v); else out.set(k, [v]); }
  return out;
};
const opt = <T>(k: string, v: T | null | undefined): Record<string, T> => (v === null || v === undefined ? {} : { [k]: v });

/**
 * Las lecturas no dependen unas de otras: si el cliente puede, una pasada en vacío registra las consultas, se envían todas en
 * una sola ida y vuelta y la segunda pasada arma los documentos con esos resultados (por el pooler, cada ida y vuelta cuenta).
 */
export async function loadDocs(db: SqlClient, cipher: PiiCipher | null): Promise<Loaded> {
  if (!db.batch) return loadWith(db, cipher);
  const sqls: string[] = [];
  await loadWith({ exec: async () => undefined, query: async <T>(sql: string) => { sqls.push(sql); return [] as T[]; } }, null);
  const results = await db.batch(sqls);
  let i = 0;
  return loadWith({
    exec: async () => undefined,
    query: async <T>(sql: string) => {
      if (sqls[i] !== sql) throw new Error('Lectura por lotes: las consultas no coinciden');
      return results[i++] as T[];
    }}, cipher);
}

async function loadWith(db: SqlClient, cipher: PiiCipher | null): Promise<Loaded> {
  const files = new Map<string, string>();
  const revisions = new Map<string, number>();
  const hiddenPii = new Set<string>();
  const put = (path: string, v: unknown): void => { files.set(path, json(v)); };
  const rev = (s: Spec, r: Row): number => { const n = r.revision as number; revisions.set(`${s.t}:${String(r[s.pk[0]!])}`, n); return n; };

  for (const r of await selectAll(db, S.settings)) {
    rev(S.settings, r);
    put(P.settings, {
      name: r.name, legal_id: r.legal_id, currency: r.currency, timezone: r.timezone, max_active_members: r.max_active_members,
      contribution_amount: r.contribution_amount, contribution_day: r.contribution_day, test_environment: r.test_environment,
      require_dual_approval_above: r.require_dual_approval_above, ...opt('coop_rules', r.coop_rules), ...opt('banner', r.banner), ...opt('demo_as_of', r.demo_as_of),
      ...(r.portal_accounts && Object.keys(r.portal_accounts as object).length ? { portal_accounts: r.portal_accounts } : {})});
  }
  // El usuario de las tareas automáticas no es una cuenta que se administre desde la aplicación.
  for (const r of await selectAll(db, S.app_user, "WHERE role <> 'SISTEMA'")) {
    rev(S.app_user, r);
    const scope = (r.product_scope as string[]) ?? [];
    put(P.user(r.id as string), {
      id: r.id, username: r.username, display_name: r.display_name, role: r.role, extra_permissions: r.extra_permissions, password_hash: '',
      active: r.active, must_change_password: r.must_change_password, created_at: r.created_at, member_id: r.member_id, ...(scope.length ? { product_scope: scope } : {})});
  }
  for (const r of await selectAll(db, S.product_version)) {
    const { revision: _r, ...rest } = r;
    put(P.product(r.id as string), { ...rest, revision: rev(S.product_version, r) });
  }
  const balances = new Map((await db.query<{ id: string; balance: string }>('SELECT id::text AS id, balance::text AS balance FROM coopasaportes.treasury_balance')).map((b) => [b.id, b.balance]));
  for (const r of await selectAll(db, S.treasury_account)) put(P.account(r.id as string), { ...r, balance: m2(balances.get(r.id as string) ?? r.opening_balance as string) });

  // Afiliados: datos personales descifrados solo si la sesión los ve (gerencia y caja, o el propio socio).
  const pii = new Map((await db.query<Row>(`SELECT member_id::text AS member_id, key_version::int AS key_version, ${PII_FIELDS.map((f) => `${f}_enc`).join(', ')} FROM coopasaportes.member_pii`)).map((r) => [r.member_id as string, r]));
  const docs = group(await db.query<DocRow & { member_id: string; content_type: string; size_bytes: number; uploaded_by: string }>(
    `SELECT id::text AS id, member_id::text AS member_id, kind::text AS kind, object_key AS path, content_type, size_bytes, uploaded_by,
       ${selectExpr('uploaded_at', 'ts')} FROM coopasaportes.member_document WHERE deleted_at IS NULL`), (d) => d.member_id);
  const memberDocs = new Map<string, DocRow[]>();
  const index = { doc_keys: {} as Record<string, string>, rtn_keys: {} as Record<string, string> };
  const members = new Map<string, Doc>();
  for (const r of await selectAll(db, S.member)) {
    const id = r.id as string;
    const p = pii.get(id);
    const plain: Record<string, string | null> = {};
    for (const f of PII_FIELDS) {
      const enc = p?.[`${f}_enc`] as Uint8Array | null | undefined;
      if (enc && !cipher) throw new Error('Faltan PII_KEY y PII_INDEX_KEY para leer los datos personales');
      plain[f] = enc ? cipher!.decrypt(enc, `${id}:${f}`, p!.key_version as number) : PII_NULLABLE.has(f) ? null : '';
    }
    if (!p) hiddenPii.add(id);
    const key = p ? docKey(r.doc_type as string, plain.doc_number ?? '') : (r.doc_key as string);
    index.doc_keys[key] = id;
    if (plain.rtn) index.rtn_keys[normalizeKey(plain.rtn)] = id;
    const mine = docs.get(id) ?? [];
    memberDocs.set(id, mine);
    const { revision: _r, doc_key: _k, doc_last4: _l, rtn_key: _t, ...base } = r;
    const m: Doc = {
      ...base, ...plain, doc_key: key, revision: rev(S.member, r),
      ...(mine.length ? { documents: Object.fromEntries(mine.map((d) => [d.kind, { content_type: d.content_type, size: d.size_bytes, uploaded_at: d.uploaded_at, uploaded_by: d.uploaded_by, path: d.path }])) } : {})};
    members.set(id, m);
    put(P.member(id), m);
  }
  put(P.memberIndex, index);

  for (const [period, list] of group(await selectAll(db, S.contribution_obligation, 'ORDER BY id'), (o) => o.period as string)) put(P.obligations(period), list);

  // Préstamos con sus filas: plan, tabla real con sus pagos vigentes, aprobaciones y excepciones.
  const sched = group(await selectAll(db, S.loan_schedule_row, 'ORDER BY loan_id, n'), (x) => x.loan_id);
  const lines = group(await selectAll(db, S.loan_ledger_line, 'ORDER BY loan_id, n'), (x) => x.loan_id);
  const payRows = await db.query<PayRow & { loan_id: string }>(
    `SELECT id::text AS id, loan_id::text AS loan_id, ledger_n AS n, pay_date::text AS date, amount::text AS amount, ref, receipt_id::text AS receipt_id
     FROM coopasaportes.loan_payment WHERE reversal_receipt_id IS NULL ORDER BY created_at, id`);
  const payments = group(payRows, (x) => x.loan_id) as Map<string, PayRow[]>;
  const approvals = group(await db.query<Row>('SELECT loan_id::text AS loan_id, approver FROM coopasaportes.loan_approval ORDER BY approved_at, approver'), (x) => x.loan_id);
  const exceptions = group(await selectAll(db, S.loan_exception, 'ORDER BY loan_id, seq'), (x) => x.loan_id);
  const drawReversals = new Map((await selectAll(db, S.loan_draw_reversal)).map((x) => [x.draw_id as string, x]));
  const draws = group(await selectAll(db, S.loan_draw, 'ORDER BY loan_id, seq'), (x) => x.loan_id);
  for (const r of await selectAll(db, S.loan)) {
    const id = r.id as string;
    const pays = group(payments.get(id) ?? [], (p) => p.n);
    const { _ledger, _refinances, ...request } = (r.request ?? {}) as Doc;
    const strip = (x: Row): Row => { const { loan_id: _x, ...rest } = x; return rest; };
    put(P.loan(id), {
      id, number: r.number, member_id: r.member_id, product_id: r.product_version_id, product_code: r.product_code, status: r.status,
      principal: r.principal, installments: r.installments, purpose: r.purpose, requested_at: r.requested_at, approved_by: r.approved_by,
      approved_at: r.approved_at, disbursed_at: r.disbursed_at, disbursement_date: r.disbursement_date, disbursement_account_id: r.disbursement_account_id,
      contract: r.contract, schedule: (sched.get(id) ?? []).map(strip),
      paid: { capital: r.paid_capital, interest: r.paid_interest, fees: r.paid_fees, late: r.paid_late }, guarantee_reserved: r.guarantee_reserved,
      exceptions: (exceptions.get(id) ?? []).map((e) => ({ rule: e.rule, reason: e.reason, approver: e.approver })), revision: rev(S.loan, r),
      ...(_ledger ? { ledger: (lines.get(id) ?? []).map((l) => {
        // Lo entregado en el período solo aparece en las filas que lo tienen (préstamo entregado por partes).
        const { drawn, ...line } = strip(l);
        return { ...line, ...(Number(drawn) ? { drawn } : {}), payments: (pays.get(l.n as number) ?? []).map((p) => ({ date: p.date, amount: p.amount, ref: p.ref })) };
      }) } : {}),
      ...(draws.has(id) ? { draws: draws.get(id)!.map((d) => {
        const rv = drawReversals.get(d.id as string);
        return {
          id: d.id, seq: d.seq, date: d.draw_date, amount: d.amount, account_id: d.account_id, period: d.period, entry_id: d.journal_entry_id, by: d.created_by, at: d.created_at,
          ...((d.seq as number) > 1 ? { interest: d.interest } : {}),
          ...(rv ? { reversal: { reason: rv.reason, by: rv.reversed_by, at: rv.reversed_at, entry_id: rv.journal_entry_id } } : {})};
      }) } : {}),
      ...(r.draws_closed_at ? { draws_closed: { reason: r.draws_closed_reason, by: r.draws_closed_by, at: r.draws_closed_at } } : {}),
      origin: r.origin, guarantor_member_id: r.guarantor_member_id, ...(_refinances !== undefined ? { refinances: _refinances } : {}),
      closed_reason: r.closed_reason, refinanced_by: r.refinanced_by, import_meta: r.import_meta,
      accrual: r.accrual, approvals: (approvals.get(id) ?? []).map((a) => a.approver), requested_by: r.requested_by, closed_at: r.closed_at,
      decision_reason: r.decision_reason, request});
  }

  // Asientos agrupados por evento (el comando que los creó).
  const jLines = group(await selectAll(db, S.journal_line, 'ORDER BY entry_id, line_no'), (x) => x.entry_id);
  const entries = await selectAll(db, S.journal_entry, 'ORDER BY created_at, id');
  const eventOfEntry = new Map(entries.map((e) => [e.id as string, e.event_id as string]));
  for (const [eventId, list] of group(entries, (e) => e.event_id as string)) {
    put(P.journal(monthOf(list[0]!.entry_date as string), eventId), list.map((e) => ({
      id: e.id, date: e.entry_date, event_id: e.event_id, description: e.description,
      lines: (jLines.get(e.id) ?? []).map((l) => ({ account: l.account, debit: l.debit, credit: l.credit, ...opt('memo', l.memo) })),
      ...opt('reverses', e.reverses_entry_id), ...opt('reversal_reason', e.reversal_reason)})));
  }

  const allocs = group(await selectAll(db, S.receipt_allocation, 'ORDER BY receipt_id, line_no'), (x) => x.receipt_id);
  const proofs = new Map((await selectAll(db, S.receipt_proof)).map((x) => [x.receipt_id as string, x]));
  const pendings = new Map((await selectAll(db, S.receipt_proof_pending)).map((x) => [x.receipt_id as string, x]));
  const reversals = new Map((await selectAll(db, S.receipt_reversal)).map((x) => [x.receipt_id as string, x]));
  for (const r of await selectAll(db, S.receipt)) {
    const id = r.id as string;
    const pr = proofs.get(id);
    const pe = pendings.get(id);
    const rv = reversals.get(id);
    put(P.receipt(monthOf(r.created_at as string), id), {
      ...r, journal_entry_id: r.journal_entry_id ?? '', ...opt('revision_ref', r.revision_ref),
      allocations: (allocs.get(id) ?? []).map((a) => ({ component: a.component, amount: a.amount, ...opt('loan_id', a.loan_id), ...opt('obligation_id', a.obligation_id), ...opt('period', a.period) })),
      reversed_by: rv?.reversed_by ?? null,
      reversal: rv ? { reason: rv.reason, by: rv.reversed_by, at: rv.reversed_at, command_id: eventOfEntry.get(rv.journal_entry_id as string) ?? '', journal_entry_id: rv.journal_entry_id } : null,
      ...(pr ? { proof: { content_type: pr.content_type, size: pr.size_bytes, uploaded_at: pr.uploaded_at, uploaded_by: pr.uploaded_by, path: pr.object_key } } : {}),
      ...(pe ? { proof_pending: { reason: pe.reason, by: pe.marked_by, at: pe.marked_at } } : {})});
  }

  // Pagos reportados desde el portal, con su decisión. La huella (en hexadecimal) permite comprobar, al decidir, que el archivo que
  // se mueve de la carpeta de pendientes a la definitiva es el mismo que subió el socio.
  const decisions = new Map((await selectAll(db, S.payment_report_decision)).map((x) => [x.report_id as string, x]));
  const reportSha = new Map((await db.query<{ id: string; h: string }>("SELECT id::text AS id, encode(sha256, 'hex') AS h FROM coopasaportes.payment_report")).map((x) => [x.id, x.h]));
  for (const r of await selectAll(db, S.payment_report)) {
    const d = decisions.get(r.id as string);
    put(P.paymentReport(r.id as string), {
      id: r.id, member_id: r.member_id, kind: r.kind, product_code: r.product_code, loan_id: r.loan_id, obligation_id: r.obligation_id, amount: r.amount,
      deposit_date: r.deposit_date, reference: r.reference, note: r.note,
      proof: { path: r.object_key, content_type: r.content_type, size: r.size_bytes, sha256: reportSha.get(r.id as string) ?? '' },
      reported_by: r.reported_by, reported_at: r.reported_at,
      decision: d ? { status: d.status, reason: d.reason, receipt_id: d.receipt_id, path: d.object_key, by: d.decided_by, at: d.decided_at } : null});
  }

  // Peticiones de préstamo del portal, con su decisión.
  const requestDecisions = new Map((await selectAll(db, S.loan_request_decision)).map((x) => [x.request_id as string, x]));
  for (const r of await selectAll(db, S.loan_request)) {
    const d = requestDecisions.get(r.id as string);
    put(P.loanRequest(r.id as string), {
      id: r.id, member_id: r.member_id, product_id: r.product_version_id, product_code: r.product_code, amount: r.amount, installments: r.installments,
      purpose: r.purpose, note: r.note, requested_by: r.requested_by, requested_at: r.requested_at,
      decision: d ? { status: d.status, reason: d.reason, loan_id: d.loan_id, by: d.decided_by, at: d.decided_at } : null});
  }

  const moves = await selectAll(db, S.savings_move, 'WHERE reversal_receipt_id IS NULL ORDER BY member_id, move_date, created_at, id');
  for (const [memberId, list] of group(moves, (m) => m.member_id as string)) {
    put(P.savings(memberId), {
      member_id: memberId, revision: list.length,
      moves: list.map((m) => ({ id: m.id, member_id: m.member_id, date: m.move_date, kind: m.kind, amount: m.amount, note: m.note, ref: m.ref, source: m.source,
        ...opt('closing_id', m.closing_id), ...opt('receipt_id', m.receipt_id), ...opt('command_id', m.command_id) }))});
  }

  const cRows = group(await selectAll(db, S.closing_row), (x) => x.closing_id);
  for (const c of await selectAll(db, S.closing)) {
    const rows = (cRows.get(c.id) ?? []).map((x) => {
      const m = members.get(x.member_id as string);
      return { member_id: x.member_id, member_code: m?.code ?? '', member_name: m ? `${m.first_names} ${m.last_names}` : '', opening: x.opening, deposits: x.deposits,
        withdrawals: x.withdrawals, theoretical: x.theoretical, adjusted: x.adjusted, detail: x.detail, official: x.official };
    }).sort((a, b) => String(a.member_code).localeCompare(String(b.member_code)));
    put(P.closing(c.id as string), {
      id: c.id, label: c.label, start: c.period_start, end: c.period_end, monthly_rate: c.monthly_rate, status: c.status, income: c.income, expenses: c.expenses,
      utility: c.utility, theoretical_total: c.theoretical_total, factor: c.factor, distributed: c.distributed, surplus: c.surplus, rows, source: c.source,
      confirmed_at: c.confirmed_at, confirmed_by: c.confirmed_by, official: c.official});
  }

  // Eventos: solo los de la carga histórica (cargarRecibo.ts, claves `carga-…`), para reconocer sus recibos. Los demás no se leen.
  for (const e of await selectAll(db, S.event, "WHERE idempotency_key LIKE 'carga-%'")) {
    put(P.event(monthOf(e.at as string), e.id as string), {
      id: e.id, type: e.type, actor: e.actor, at: e.at, business_date: e.business_date, prev_rev: e.prev_rev, payload_hash: e.payload_hash,
      journal_entry_ids: [], audit_ids: [], idempotency_key: e.idempotency_key});
  }

  const idem: Record<string, unknown> = {};
  for (const r of await selectAll(db, S.idempotency_key)) {
    idem[r.scope as string] = { hash: r.request_hash, command_id: r.command_id, committed_at: r.committed_at, data: openResponse(cipher, r.scope as string, r.response) };
  }
  if (Object.keys(idem).length) put(P.idempotency, idem);

  const counters = { member: 0, loan: 0, receipt: {} as Record<string, number> };
  for (const r of await selectAll(db, S.counter)) {
    const [name, year] = String(r.name).split(':');
    if (name === 'receipt' && year) counters.receipt[year] = r.value as number;
    else if (name === 'member' || name === 'loan') counters[name] = r.value as number;
  }
  put(P.counters, counters);

  const audits = await selectAll(db, S.audit_log, 'ORDER BY chain_pos');
  for (const [month, list] of group(audits, (a) => monthOf(a.at as string))) {
    put(P.audit(month), list.map((a) => ({ id: a.id, at: a.at, actor: a.actor, action: a.action, entity: a.entity, entity_id: a.entity_id, command_id: a.correlation_id ?? '', ...opt('detail', a.detail) })));
  }
  for (const r of await selectAll(db, S.aux_document)) put(r.path as string, r.content);

  const [v] = await db.query<{ v: string | null }>('SELECT coopasaportes.data_version()::text AS v');
  return { files, version: v?.v ?? '0', revisions, payments, memberDocs, hiddenPii };
}

/** La respuesta guardada para la idempotencia puede llevar datos personales: va cifrada, atada a su clave de idempotencia. */
function sealResponse(cipher: PiiCipher | null, scope: string, data: unknown): unknown {
  if (!cipher) throw new Error('Faltan PII_KEY y PII_INDEX_KEY');
  return { v: cipher.version, enc: cipher.encrypt(JSON.stringify(data ?? null), `idem:${scope}`).toString('base64') };
}
function openResponse(cipher: PiiCipher | null, scope: string, stored: unknown): unknown {
  const s = stored as { v?: number; enc?: string } | null;
  if (!s?.enc || !s.v) return stored;
  if (!cipher) throw new Error('Faltan PII_KEY y PII_INDEX_KEY');
  return JSON.parse(cipher.decrypt(Buffer.from(s.enc, 'base64'), `idem:${scope}`, s.v));
}

/* ───────── Documento → filas ───────── */

export interface PlanEnv {
  cipher: PiiCipher | null;
  /** Usuario de la sesión (null = propietario: siembra o importación). */
  sessionUserId: string | null;
  actorName: string;
  /** Adjuntos de este mismo cambio (para su huella SHA-256). */
  blobs: Map<string, string>;
  /** Folio → id de recibo, para vincular los pagos de la tabla real con su recibo. */
  receiptByFolio: () => Map<string, string>;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const nn = (v: unknown): unknown => (v === undefined ? null : v);
const blind = (cipher: PiiCipher | null, kind: 'doc' | 'rtn', v: string): string => {
  if (v.startsWith(BLIND_PREFIX)) return v;
  if (!cipher) throw new Error('Faltan PII_KEY y PII_INDEX_KEY para el índice ciego');
  return cipher.blindIndex(kind, v);
};

function assignIds<T extends { kind?: string }>(items: T[], known: { id: string }[], same: (a: T, b: any) => boolean): string[] {
  const used = new Set<string>();
  return items.map((it) => {
    const hit = known.find((k) => !used.has(k.id) && same(it, k));
    if (hit) { used.add(hit.id); return hit.id; }
    return randomUUID();
  });
}

function memberRows(m: Doc, base: Loaded, env: PlanEnv): Rows {
  const id = m.id as string;
  const docNumber = normalizeKey(String(m.doc_number ?? ''));
  const out: Rows = {
    member: [{
      id, code: m.code, kind: m.kind ?? 'SOCIO', status: m.status, status_reason: m.status_reason ?? '', first_names: m.first_names, last_names: m.last_names,
      doc_type: m.doc_type, doc_key: blind(env.cipher, 'doc', m.doc_key), doc_last4: docNumber ? docNumber.slice(-4) : undefined,
      rtn_key: m.rtn ? blind(env.cipher, 'rtn', normalizeKey(m.rtn)) : base.hiddenPii.has(id) ? undefined : null,
      nationality: m.nationality ?? '', occupation: m.occupation ?? '', department: m.department ?? '', municipality: m.municipality ?? '',
      join_date: nn(m.join_date), resolution_ref: m.resolution_ref ?? '', notes: m.notes ?? '', synthetic: m.synthetic ?? false,
      created_by: m.created_by, created_at: m.created_at, updated_at: m.updated_at}]};
  if (!base.hiddenPii.has(id)) out.member_pii = [{ member_id: id, ...Object.fromEntries(PII_FIELDS.map((f) => [f, m[f] === null || m[f] === undefined || m[f] === '' ? null : String(m[f])])) }];
  const metas: Doc[] = Object.entries((m.documents ?? {}) as Record<string, Doc>).map(([kind, d]) => ({ kind, ...d }));
  const ids = assignIds(metas, base.memberDocs.get(id) ?? [], (a, b: DocRow) => a.kind === b.kind && a.path === b.path && a.uploaded_at === b.uploaded_at);
  out.member_document = metas.map((d, i) => ({ id: ids[i], member_id: id, kind: d.kind, object_key: d.path, content_type: d.content_type, size_bytes: d.size, uploaded_at: d.uploaded_at, uploaded_by: d.uploaded_by }));
  return out;
}

function loanRows(l: Doc, base: Loaded, env: PlanEnv): Rows {
  const id = l.id as string;
  const request = { ...(l.request ?? {}), ...(l.ledger ? { _ledger: true } : {}), ...(l.refinances !== undefined ? { _refinances: l.refinances } : {}) };
  const out: Rows = {
    loan: [{
      id, number: l.number, member_id: l.member_id, guarantor_member_id: nn(l.guarantor_member_id), product_version_id: l.product_id, product_code: l.product_code,
      status: l.status, principal: l.principal, installments: l.installments, purpose: l.purpose, requested_at: l.requested_at, requested_by: nn(l.requested_by),
      approved_by: nn(l.approved_by), approved_at: nn(l.approved_at), decision_reason: nn(l.decision_reason), disbursed_at: nn(l.disbursed_at),
      disbursement_date: nn(l.disbursement_date), disbursement_account_id: nn(l.disbursement_account_id), contract: nn(l.contract),
      paid_capital: l.paid.capital, paid_interest: l.paid.interest, paid_fees: l.paid.fees, paid_late: l.paid.late, guarantee_reserved: l.guarantee_reserved,
      accrual: nn(l.accrual), request, origin: l.origin ?? 'SISTEMA', closed_at: nn(l.closed_at), closed_reason: nn(l.closed_reason),
      refinanced_by: nn(l.refinanced_by), import_meta: nn(l.import_meta),
      draws_closed_at: l.draws_closed?.at ?? null, draws_closed_by: l.draws_closed?.by ?? null, draws_closed_reason: l.draws_closed?.reason ?? null}],
    loan_schedule_row: (l.schedule ?? []).map((r: Doc) => ({ loan_id: id, ...r })),
    loan_ledger_line: (l.ledger ?? []).map(({ payments: _p, ...r }: Doc) => ({ loan_id: id, ...r, drawn: r.drawn ?? '0.00' })),
    loan_draw: (l.draws ?? []).map((d: Doc) => ({
      id: d.id, loan_id: id, seq: d.seq, draw_date: d.date, period: d.period, amount: d.amount, interest: d.interest ?? '0.00', account_id: d.account_id,
      journal_entry_id: d.entry_id, created_by: d.by, created_at: d.at})),
    loan_draw_reversal: (l.draws ?? []).filter((d: Doc) => d.reversal).map((d: Doc) => ({
      draw_id: d.id, reason: d.reversal.reason, reversed_by: d.reversal.by, reversed_at: d.reversal.at, journal_entry_id: d.reversal.entry_id})),
    loan_approval: (l.approvals ?? []).map((approver: string) => ({ loan_id: id, approver })),
    loan_exception: (l.exceptions ?? []).map((e: Doc, i: number) => ({ loan_id: id, seq: i + 1, rule: e.rule, reason: e.reason, approver: e.approver })),
    // Lo que se refinancia queda en la base al entregarse el préstamo (antes es solo el plan de la solicitud, dentro de request).
    loan_refinance: DISBURSED.has(l.status) ? (l.refinances ?? []).map((r: Doc) => ({ loan_id: id, refinanced_loan_id: r.loan_id, number: r.number, amount: r.amount })) : []};
  const pays = (l.ledger ?? []).flatMap((line: Doc) => (line.payments ?? []).map((p: Doc) => ({ n: line.n as number, ...p })));
  const known = base.payments.get(id) ?? [];
  const ids = assignIds(pays, known, (a: Doc, b: PayRow) => a.n === b.n && a.date === b.date && a.amount === b.amount && a.ref === b.ref);
  out.loan_payment = pays.map((p: Doc, i: number) => {
    const k = known.find((x) => x.id === ids[i]);
    return { id: ids[i], loan_id: id, ledger_n: p.n, pay_date: p.date, amount: p.amount, ref: p.ref ?? '', receipt_id: k ? k.receipt_id : env.receiptByFolio().get(p.ref) ?? null };
  });
  return out;
}

function receiptRows(r: Doc): Rows {
  const id = r.id as string;
  return {
    receipt: [{ id, folio: r.folio, member_id: r.member_id, business_date: r.business_date, account_id: r.account_id, method: r.method, external_ref: r.external_ref ?? '',
      total: r.total, created_by: r.created_by, created_at: r.created_at, command_id: r.command_id, journal_entry_id: r.journal_entry_id || null, revision_ref: nn(r.revision_ref) }],
    receipt_allocation: (r.allocations ?? []).map((a: Doc, i: number) => ({ receipt_id: id, line_no: i + 1, component: a.component, amount: a.amount, loan_id: nn(a.loan_id), obligation_id: nn(a.obligation_id), period: nn(a.period) })),
    receipt_proof: r.proof?.path ? [{ receipt_id: id, object_key: r.proof.path, content_type: r.proof.content_type, size_bytes: r.proof.size, uploaded_at: r.proof.uploaded_at, uploaded_by: r.proof.uploaded_by }] : [],
    receipt_proof_pending: r.proof_pending ? [{ receipt_id: id, reason: r.proof_pending.reason, marked_by: r.proof_pending.by, marked_at: r.proof_pending.at }] : [],
    receipt_reversal: r.reversal ? [{ receipt_id: id, reason: r.reversal.reason, reversed_by: r.reversal.by, reversed_at: r.reversal.at, journal_entry_id: nn(r.reversal.journal_entry_id) }] : []};
}

/** Filas de un documento según su ruta. null = documento derivado que no se guarda (se recalcula al leer). */
function rowsOf(path: string, doc: Doc | null, base: Loaded, env: PlanEnv): Rows | null {
  if (path === P.memberIndex) return null;
  if (doc === null) return {};
  if (path === P.settings) return { settings: [{ id: true, ...doc, coop_rules: nn(doc.coop_rules), banner: nn(doc.banner), demo_as_of: nn(doc.demo_as_of), portal_accounts: doc.portal_accounts ?? {} }] };
  if (path.startsWith('config/access/')) {
    return { app_user: [{ id: doc.id, username: doc.username, display_name: doc.display_name, role: doc.role, extra_permissions: doc.extra_permissions ?? [],
      password_hash: doc.password_hash || undefined, active: doc.active, must_change_password: doc.must_change_password ?? false, member_id: nn(doc.member_id),
      created_at: doc.created_at, product_scope: doc.product_scope ?? [] }] };
  }
  if (path.startsWith('config/products/')) {
    const { revision: _r, ...p } = doc;
    return { product_version: [{ ...p, campaign: nn(p.campaign), approved_by: nn(p.approved_by), approval_reference: nn(p.approval_reference) }] };
  }
  if (path.startsWith('state/treasury/')) return { treasury_account: [{ id: doc.id, code: doc.code, name: doc.name, kind: doc.kind, active: doc.active, opening_balance: doc.opening_balance }] };
  if (path.startsWith('state/members/')) return memberRows(doc, base, env);
  if (path.startsWith('state/obligations/')) return { contribution_obligation: (doc as unknown as Doc[]).map((o) => ({ ...o })) };
  if (path.startsWith('state/loans/')) return loanRows(doc, base, env);
  if (path.startsWith('state/savings/')) {
    return { savings_move: (doc.moves as Doc[]).map((m) => ({ id: m.id, member_id: m.member_id, move_date: m.date, kind: m.kind, amount: m.amount, note: m.note ?? '', ref: m.ref ?? '',
      source: m.source, closing_id: nn(m.closing_id), receipt_id: nn(m.receipt_id), command_id: nn(m.command_id) })) };
  }
  if (path.startsWith('state/closings/')) {
    return {
      closing: [{ id: doc.id, label: doc.label, period_start: doc.start, period_end: doc.end, monthly_rate: doc.monthly_rate, status: doc.status, income: doc.income,
        expenses: doc.expenses ?? [], utility: doc.utility, theoretical_total: doc.theoretical_total, factor: doc.factor, distributed: doc.distributed, surplus: doc.surplus,
        source: doc.source, confirmed_at: nn(doc.confirmed_at), confirmed_by: nn(doc.confirmed_by), official: nn(doc.official) }],
      closing_row: (doc.rows as Doc[]).map((r) => ({ closing_id: doc.id, member_id: r.member_id, opening: r.opening, deposits: r.deposits, withdrawals: r.withdrawals,
        theoretical: r.theoretical, adjusted: r.adjusted, official: nn(r.official), detail: r.detail ?? [] }))};
  }
  if (path.startsWith('state/import/') || path.startsWith('state/reminders/')) return { aux_document: [{ path, content: doc }] };
  if (path === P.idempotency) {
    return { idempotency_key: Object.entries(doc).map(([scope, e]: [string, Doc]) => {
      const [userId = '', command = ''] = scope.split(':');
      return { scope, user_id: UUID.test(userId) ? userId : null, command, request_hash: e.hash, command_id: e.command_id, committed_at: e.committed_at, response: e.data };
    }) };
  }
  if (path === P.counters) {
    return { counter: [{ name: 'member', value: doc.member ?? 0 }, { name: 'loan', value: doc.loan ?? 0 },
      ...Object.entries(doc.receipt ?? {}).map(([y, v]) => ({ name: `receipt:${y}`, value: v }))].filter((c) => (c.value as number) > 0) };
  }
  if (path.startsWith('events/')) {
    return { event: [{ id: doc.id, type: doc.type, actor: doc.actor, actor_user_id: UUID.test(doc.actor) ? doc.actor : null, at: doc.at, business_date: doc.business_date,
      prev_rev: nn(doc.prev_rev), payload_hash: nn(doc.payload_hash), idempotency_key: nn(doc.idempotency_key) }] };
  }
  if (path.startsWith('journals/')) {
    const list = doc as unknown as Doc[];
    return {
      journal_entry: list.map((e) => ({ id: e.id, entry_date: e.date, event_id: e.event_id, description: e.description, reverses_entry_id: nn(e.reverses), reversal_reason: nn(e.reversal_reason) })),
      journal_line: list.flatMap((e) => (e.lines as Doc[]).map((l, i) => ({ entry_id: e.id, line_no: i + 1, account: l.account, debit: l.debit, credit: l.credit, memo: nn(l.memo) })))};
  }
  if (path.startsWith('receipts/')) return receiptRows(doc);
  if (path.startsWith('state/payment_reports/')) {
    const d = doc.decision as Doc | null;
    return {
      payment_report: [{ id: doc.id, member_id: doc.member_id, kind: doc.kind, product_code: doc.product_code, loan_id: nn(doc.loan_id), obligation_id: nn(doc.obligation_id),
        amount: doc.amount, deposit_date: doc.deposit_date, reference: doc.reference ?? '', note: doc.note ?? '', object_key: doc.proof.path,
        content_type: doc.proof.content_type, size_bytes: doc.proof.size, reported_by: doc.reported_by, reported_at: doc.reported_at }],
      payment_report_decision: d ? [{ report_id: doc.id, status: d.status, reason: d.reason ?? '', receipt_id: nn(d.receipt_id), object_key: d.path, decided_by: d.by, decided_at: d.at }] : []};
  }
  if (path.startsWith('state/loan_requests/')) {
    const d = doc.decision as Doc | null;
    return {
      loan_request: [{ id: doc.id, member_id: doc.member_id, product_version_id: doc.product_id, product_code: doc.product_code, amount: doc.amount,
        installments: doc.installments, purpose: doc.purpose, note: doc.note ?? '', requested_by: doc.requested_by, requested_at: doc.requested_at }],
      loan_request_decision: d ? [{ request_id: doc.id, status: d.status, reason: d.reason ?? '', loan_id: nn(d.loan_id), decided_by: d.by, decided_at: d.at }] : []};
  }
  if (path.startsWith('audit/')) {
    return { audit_log: (doc as unknown as Doc[]).map((a) => ({ id: a.id, at: a.at, actor: a.actor, action: a.action, entity: a.entity, entity_id: a.entity_id,
      correlation_id: UUID.test(a.command_id ?? '') ? a.command_id : null, detail: nn(a.detail) })) };
  }
  throw new Error(`Documento sin correspondencia en la base: ${path}`);
}

/* ───────── Diferencia → operaciones ───────── */

export type Op =
  | { phase: number; kind: 'ins' | 'upd' | 'del'; spec: Spec; row: Row; set?: string[]; revision?: number }
  | { phase: number; kind: 'sql'; sql: string; params: unknown[] };

export class StaleRowError extends Error {
  constructor(table: string) { super(`La fila de ${table} cambió mientras se procesaba el comando`); }
}

const same = (a: unknown, b: unknown): boolean => JSON.stringify(nn(a)) === JSON.stringify(nn(b));
const keyOf = (s: Spec, r: Row): string => s.pk.map((k) => String(r[k])).join('|');
const sha = (dataUrl: string): Buffer => createHash('sha256').update(Buffer.from(dataUrl.slice(dataUrl.indexOf(',') + 1), 'base64')).digest();

/** Operaciones para pasar de la foto `base` a los cambios del comando, en el orden que exige la base. */
export function plan(base: Loaded, changes: Record<string, string | null>, env: PlanEnv): Op[] {
  const ops: Op[] = [];
  const parse = (s: string | null | undefined): Doc | null => (s === null || s === undefined ? null : JSON.parse(s) as Doc);
  for (const [path, content] of Object.entries(changes)) {
    if (path.startsWith(`${BLOB_ROOT}/`)) continue;
    const before = rowsOf(path, parse(base.files.get(path)), base, env);
    const after = rowsOf(path, parse(content), base, env);
    if (!before || !after) continue;
    for (const t of new Set([...Object.keys(before), ...Object.keys(after)])) diff(S[t as keyof typeof S], before[t] ?? [], after[t] ?? [], base, env, ops);
  }
  return ops.sort((a, b) => a.phase - b.phase);
}

function diff(s: Spec, before: Row[], after: Row[], base: Loaded, env: PlanEnv, ops: Op[]): void {
  const old = new Map(before.map((r) => [keyOf(s, r), r]));
  const next = new Map(after.map((r) => [keyOf(s, r), r]));
  for (const [k, r] of next) {
    const o = old.get(k);
    if (!o) {
      ops.push({ phase: s.ins, kind: 'ins', spec: s, row: encode(s, r, env) });
      if (s.t === 'audit_log' && r.action === 'movement.review') {
        // La revisión de movimientos también queda en movement_review: la base impide revisar lo propio.
        for (const auditId of ((r.detail as Doc)?.audit_ids ?? []) as string[]) {
          ops.push({ phase: s.ins + 1, kind: 'sql', sql: 'INSERT INTO coopasaportes.movement_review (audit_id, reviewed_by, note) VALUES ($1, $2, $3)',
            params: [auditId, env.sessionUserId ?? r.actor, String((r.detail as Doc)?.note ?? '').slice(0, 500)] });
        }
      }
      continue;
    }
    let set = Object.keys(s.cols).filter((c) => !s.pk.includes(c) && (c in r || c in o) && !same(o[c], r[c]) && !(s.writeOnly?.includes(c) && r[c] === undefined));
    if (!set.length) continue;
    if (s.upd === undefined) throw new Error(`${s.t} es de solo inserción: no se modifica (${set.join(', ')})`);
    const revision = s.revision ? base.revisions.get(`${s.t}:${k}`) : undefined;
    if (s.t === 'app_user' && set.includes('password_hash') && r.id === env.sessionUserId) {
      // La propia contraseña solo se cambia por la función de la base (exige autenticación reciente). Va al final: cierra todas
      // las sesiones del usuario, incluida la de esta transacción, y sin sesión no se podría registrar el evento ni la bitácora.
      set = set.filter((c) => c !== 'password_hash' && c !== 'must_change_password');
      if (set.length) ops.push({ phase: s.upd, kind: 'upd', spec: s, row: r, set, ...(revision !== undefined ? { revision } : {}) });
      ops.push({ phase: 99, kind: 'sql', sql: 'SELECT coopasaportes.user_set_own_password($1)', params: [r.password_hash] });
      continue;
    }
    if (s.t === 'member_pii') set = Object.keys(s.cols).filter((c) => c !== 'member_id');
    ops.push({ phase: s.upd, kind: 'upd', spec: s, row: encode(s, r, env), set: s.t === 'member_pii' ? [...set.map((c) => `${c}_enc`), 'key_version'] : set, ...(revision !== undefined ? { revision } : {}) });
  }
  for (const [k, o] of old) {
    if (next.has(k)) continue;
    if (!s.onDelete || s.del === undefined) throw new Error(`${s.t} no admite borrar filas (${k})`);
    if (s.onDelete === 'reverse' && !o.receipt_id) throw new Error(`${s.t} ${k}: solo se anula un movimiento que vino de un recibo`);
    ops.push({ phase: s.del, kind: 'del', spec: s, row: o });
  }
}

/** Valores que se calculan solo al escribir: datos cifrados, huellas de adjuntos y respuestas de idempotencia. */
function encode(s: Spec, r: Row, env: PlanEnv): Row {
  if (s.t === 'member_pii') {
    if (!env.cipher) throw new Error('Faltan PII_KEY y PII_INDEX_KEY para guardar datos personales');
    const id = r.member_id as string;
    const out: Row = { member_id: id, key_version: env.cipher.version };
    for (const f of PII_FIELDS) out[`${f}_enc`] = r[f] === null ? null : env.cipher.encrypt(r[f] as string, `${id}:${f}`);
    return out;
  }
  if (s.t === 'member_document' || s.t === 'receipt_proof' || s.t === 'payment_report' || s.t === 'payment_report_decision') {
    const data = env.blobs.get(r.object_key as string);
    if (!data) throw new Error(`Falta el adjunto ${String(r.object_key)} en el mismo cambio`);
    return { ...r, sha256: sha(data) };
  }
  if (s.t === 'idempotency_key') return { ...r, response: sealResponse(env.cipher, r.scope as string, r.response) };
  return r;
}

/* ───────── Ejecución ───────── */

/** Tipos SQL de cada columna (para convertir los parámetros, que viajan como texto). */
export type Catalog = Map<string, string>;
export async function loadCatalog(db: SqlClient): Promise<Catalog> {
  const rows = await db.query<{ t: string; c: string; type: string }>(`
    SELECT c.relname AS t, a.attname AS c, format_type(a.atttypid, a.atttypmod) AS type
    FROM pg_catalog.pg_attribute a JOIN pg_catalog.pg_class c ON c.oid = a.attrelid JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
    WHERE n.nspname = 'coopasaportes' AND c.relkind = 'r' AND a.attnum > 0 AND NOT a.attisdropped`);
  // format_type omite el esquema si está en search_path; se califica para que la conversión funcione en cualquier sesión.
  const builtin = /^(text|integer|smallint|bigint|numeric|boolean|date|uuid|jsonb|bytea|timestamp with time zone|text\[\])$/;
  return new Map(rows.map((r) => [`${r.t}.${r.c}`, builtin.test(r.type) || r.type.startsWith('coopasaportes.') ? r.type : `coopasaportes.${r.type}`]));
}

const pgArray = (v: unknown[]): string => `{${v.map((x) => `"${String(x).replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"`).join(',')}}`;

function param(cat: Catalog, t: string, c: string, v: unknown, params: unknown[]): string {
  if (v instanceof Raw) return v.sql;
  if (v === null || v === undefined) { params.push(null); return `$${params.length}`; }
  if (Buffer.isBuffer(v)) { params.push(v); return `$${params.length}::bytea`; }
  const type = cat.get(`${t}.${c}`);
  if (!type) throw new Error(`Columna desconocida ${t}.${c}`);
  params.push(Array.isArray(v) && !type.startsWith('jsonb') ? pgArray(v) : typeof v === 'object' ? JSON.stringify(v) : String(v));
  return `$${params.length}::text::${type}`;
}

/**
 * owner: siembra o importación como propietario. Conserva las fechas de registro del historial y, donde no las hay, la hora
 * de la base más un microsegundo por fila: el orden de inserción (el de los documentos) se mantiene aunque el reloj empate.
 */
export async function applyOps(db: SqlClient, cat: Catalog, ops: Op[], actorName: string, owner = false): Promise<void> {
  let seq = 0;
  for (const op of ops) {
    if (op.kind === 'sql') { await db.query(op.sql, op.params); continue; }
    const { spec: s, row } = op;
    const params: unknown[] = [];
    const where = (): string => s.pk.map((k) => `${k} = ${param(cat, s.t, k, row[k], params)}`).join(' AND ');
    let sql: string;
    if (op.kind === 'ins') {
      const extra = owner && s.insertExtra ? Object.fromEntries(Object.entries(s.insertExtra).map(([c, v]) => [c, v === clock ? new Raw(`clock_timestamp() + interval '${++seq} microseconds'`) : v])) : s.insertExtra;
      const cols = Object.entries(owner ? { ...extra, ...row } : { ...row, ...extra }).filter(([c, v]) => v !== undefined && (owner || !s.noInsert?.includes(c)));
      sql = `INSERT INTO coopasaportes.${s.t} (${cols.map(([c]) => c).join(', ')}) VALUES (${cols.map(([c, v]) => param(cat, s.t, c, v, params)).join(', ')})`;
      await db.query(sql, params);
      continue;
    }
    if (op.kind === 'upd') {
      const set = op.set!.map((c) => `${c} = ${param(cat, s.t, c, row[c], params)}`).join(', ');
      sql = `UPDATE coopasaportes.${s.t} SET ${set} WHERE ${where()}${op.revision !== undefined ? ` AND revision = ${param(cat, s.t, 'revision', op.revision, params)}` : ''} RETURNING 1`;
    } else if (s.onDelete === 'reverse') {
      sql = `UPDATE coopasaportes.${s.t} SET reversal_receipt_id = receipt_id WHERE ${where()} AND reversal_receipt_id IS NULL RETURNING 1`;
    } else if (s.onDelete === 'soft') {
      params.push(actorName);
      const by = `$${params.length}`;
      sql = `UPDATE coopasaportes.${s.t} SET deleted_at = now(), deleted_by = ${by}, deletion_reason = 'Reemplazado o eliminado desde el expediente' WHERE ${where()} AND deleted_at IS NULL RETURNING 1`;
    } else {
      sql = `DELETE FROM coopasaportes.${s.t} WHERE ${where()} RETURNING 1`;
    }
    if ((await db.query(sql, params)).length !== 1) throw new StaleRowError(s.t);
  }
}
