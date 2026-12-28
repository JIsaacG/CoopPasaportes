import { memberDocRel, memberFolder, receiptProofRel, type AuditEntry, type Closing, type ContributionObligation, type CoopSettings, type JournalEntry, type Member, type MemberDocKind, type LoanRequest, type PaymentReport, type ProductVersion, type ProofPlace, type SavingsAccount, type SavingsMove, type TreasuryAccount, type UserRecord } from '@coopasaportes/contracts';
import { notFound } from '../errors.js';
import { add } from '../util/money.js';
import type { Counters, EventRecord, IdemEntry, LoanRec, MemberIndex, ReceiptRec } from './types.js';
import type { Workspace } from './workspace.js';

export const P = {
  settings: 'config/settings.json',
  product: (id: string) => `config/products/${id}.json`,
  user: (id: string) => `config/access/${id}.json`,
  member: (id: string) => `state/members/${id}.json`,
  /** Ruta anterior de los documentos del expediente: solo para leer los que no tienen `path` en sus metadatos. */
  memberDoc: (id: string, kind: string) => `documents/members/${id}/${kind}.txt`,
  loan: (id: string) => `state/loans/${id}.json`,
  account: (id: string) => `state/treasury/${id}.json`,
  obligations: (period: string) => `state/obligations/${period}.json`,
  memberIndex: 'indexes/members.json',
  idempotency: 'indexes/idempotency.json',
  counters: 'counters.json',
  event: (month: string, id: string) => `events/${month}/${id}.json`,
  journal: (month: string, eventId: string) => `journals/${month}/${eventId}.json`,
  receipt: (month: string, id: string) => `receipts/${month}/${id}.json`,
  /** Ruta anterior de los comprobantes: solo para leer los que no tienen `path` en sus metadatos. */
  receiptProof: (id: string) => `documents/receipts/${id}.txt`,
  audit: (month: string) => `audit/${month}.json`,
  savings: (memberId: string) => `state/savings/${memberId}.json`,
  closing: (id: string) => `state/closings/${id}.json`,
  importReport: 'state/import/report.json',
  reminders: 'state/reminders/log.json',
  paymentReport: (id: string) => `state/payment_reports/${id}.json`,
  loanRequest: (id: string) => `state/loan_requests/${id}.json`} as const;

/**
 * Adjuntos en la carpeta de cada socio: documents/socios/<codigo>_<nombre>/{expediente,ahorro/<tipo>,prestamos/<tipo>/<numero>}/
 * (la estructura está en @coopasaportes/contracts y la descarga ZIP de la web usa la misma). La ruta se guarda en los metadatos del
 * adjunto, así que corregir el nombre del socio no rompe los archivos ya subidos (solo los nuevos van a la carpeta nueva).
 */
export const D = {
  receiptProof: (m: Pick<Member, 'code' | 'first_names' | 'last_names'>, place: ProofPlace, date: string, folio: string, contentType: string) => {
    const who = memberFolder(m);
    return `documents/socios/${who}/${receiptProofRel(who, place, date, folio, contentType)}`;
  },
  /**
   * Comprobante de un pago reportado desde el portal: mientras espera verificación, en la carpeta general de pendientes (una
   * subcarpeta por socio). Al aprobarse pasa a la carpeta oficial del producto como comprobante del recibo; al rechazarse, a
   * pagos_rechazados del socio. La carpeta de pendientes solo tiene lo que falta revisar.
   */
  reportProof: (m: Pick<Member, 'code' | 'first_names' | 'last_names'>, place: ProofPlace, date: string, reportId: string, contentType: string) => {
    const who = memberFolder(m);
    const file = receiptProofRel(who, place, date, `pago_reportado_${reportId.slice(0, 8)}`, contentType).split('/').pop()!;
    return `documents/pendientes_de_verificacion/${who}/${file}`;
  },
  rejectedProof: (m: Pick<Member, 'code' | 'first_names' | 'last_names'>, pendingPath: string) =>
    `documents/socios/${memberFolder(m)}/pagos_rechazados/${pendingPath.split('/').pop()!}`,
  memberDoc: (m: Pick<Member, 'code' | 'first_names' | 'last_names'>, kind: MemberDocKind, contentType: string) => {
    const who = memberFolder(m);
    return `documents/socios/${who}/${memberDocRel(who, kind, contentType)}`;
  }};

/** Acceso tipado a las colecciones sobre un Workspace. */
export class Repo {
  constructor(readonly ws: Workspace) {}

  private all<T>(prefix: string): T[] {
    return this.ws.list(prefix).map((p) => this.ws.read<T>(p)).filter((v): v is T => v !== undefined);
  }

  get initialized(): boolean {
    return this.ws.has(P.settings);
  }
  settings(): CoopSettings {
    const s = this.ws.read<CoopSettings>(P.settings);
    if (!s) throw notFound('Configuración');
    return s;
  }

  users(): UserRecord[] { return this.all<UserRecord>('config/access/'); }
  user(id: string): UserRecord | undefined { return this.ws.read<UserRecord>(P.user(id)); }
  userByName(username: string): UserRecord | undefined {
    const u = username.trim().toLowerCase();
    return this.users().find((x) => x.username.toLowerCase() === u);
  }
  saveUser(u: UserRecord): void { this.ws.write(P.user(u.id), u); }

  products(): ProductVersion[] { return this.all<ProductVersion>('config/products/'); }
  product(id: string): ProductVersion {
    const p = this.ws.read<ProductVersion>(P.product(id));
    if (!p) throw notFound('Producto');
    return p;
  }
  saveProduct(p: ProductVersion): void { this.ws.write(P.product(p.id), p); }

  members(): Member[] { return this.all<Member>('state/members/'); }
  member(id: string): Member {
    const m = this.ws.read<Member>(P.member(id));
    if (!m) throw notFound('Afiliado');
    return m;
  }
  saveMember(m: Member): void { this.ws.write(P.member(m.id), m); }
  memberIndex(): MemberIndex { return this.ws.read<MemberIndex>(P.memberIndex) ?? { doc_keys: {}, rtn_keys: {} }; }
  saveMemberIndex(i: MemberIndex): void { this.ws.write(P.memberIndex, i); }

  loans(): LoanRec[] { return this.all<LoanRec>('state/loans/'); }
  loan(id: string): LoanRec {
    const l = this.ws.read<LoanRec>(P.loan(id));
    if (!l) throw notFound('Préstamo');
    return l;
  }
  saveLoan(l: LoanRec): void { this.ws.write(P.loan(l.id), l); }

  accounts(): TreasuryAccount[] { return this.all<TreasuryAccount>('state/treasury/'); }
  account(id: string): TreasuryAccount {
    const a = this.ws.read<TreasuryAccount>(P.account(id));
    if (!a) throw notFound('Cuenta');
    return a;
  }
  saveAccount(a: TreasuryAccount): void { this.ws.write(P.account(a.id), a); }

  periods(): string[] { return this.ws.list('state/obligations/').map((p) => p.slice('state/obligations/'.length, -'.json'.length)); }
  obligations(period: string): ContributionObligation[] { return this.ws.read<ContributionObligation[]>(P.obligations(period)) ?? []; }
  allObligations(): ContributionObligation[] { return this.periods().flatMap((p) => this.obligations(p)); }
  saveObligations(period: string, list: ContributionObligation[]): void { this.ws.write(P.obligations(period), list); }

  receipts(): ReceiptRec[] { return this.all<ReceiptRec>('receipts/'); }
  receipt(id: string): ReceiptRec {
    const path = this.ws.list('receipts/').find((p) => p.endsWith(`/${id}.json`));
    const r = path ? this.ws.read<ReceiptRec>(path) : undefined;
    if (!r) throw notFound('Recibo');
    return r;
  }
  saveReceipt(r: ReceiptRec): void { this.ws.write(P.receipt(r.created_at.slice(0, 7), r.id), r); }

  journalEntries(): JournalEntry[] { return this.ws.list('journals/').flatMap((p) => this.ws.read<JournalEntry[]>(p) ?? []); }
  journalFor(eventId: string): JournalEntry[] {
    const path = this.ws.list('journals/').find((p) => p.endsWith(`/${eventId}.json`));
    return path ? (this.ws.read<JournalEntry[]>(path) ?? []) : [];
  }

  /**
   * El evento del comando `id`, registrado a la hora `at` (la misma del recibo o el movimiento que creó). Sobre PostgreSQL solo
   * se cargan los de la carga histórica (claves `carga-…`); los demás devuelven null.
   */
  event(id: string, at: string): EventRecord | null { return this.ws.read<EventRecord>(P.event(at.slice(0, 7), id)) ?? null; }

  auditEntries(): AuditEntry[] { return this.ws.list('audit/').flatMap((p) => this.ws.read<AuditEntry[]>(p) ?? []); }

  idempotency(): Record<string, IdemEntry> { return this.ws.read<Record<string, IdemEntry>>(P.idempotency) ?? {}; }
  saveIdempotency(i: Record<string, IdemEntry>): void { this.ws.write(P.idempotency, i); }

  counters(): Counters { return this.ws.read<Counters>(P.counters) ?? { member: 0, loan: 0, receipt: {} }; }
  nextCounter(kind: 'member' | 'loan'): number {
    const c = this.counters();
    c[kind] += 1;
    this.ws.write(P.counters, c);
    return c[kind];
  }
  nextFolio(year: string): number {
    const c = this.counters();
    c.receipt[year] = (c.receipt[year] ?? 0) + 1;
    this.ws.write(P.counters, c);
    return c.receipt[year];
  }

  savings(memberId: string): SavingsAccount { return this.ws.read<SavingsAccount>(P.savings(memberId)) ?? { member_id: memberId, moves: [], revision: 0 }; }
  allSavings(): SavingsAccount[] { return this.all<SavingsAccount>('state/savings/'); }
  addSavingsMoves(memberId: string, moves: SavingsMove[]): void {
    const acc = this.savings(memberId);
    this.ws.write(P.savings(memberId), { ...acc, moves: [...acc.moves, ...moves].sort((a, b) => a.date.localeCompare(b.date)), revision: acc.revision + 1 });
  }

  paymentReports(): PaymentReport[] { return this.all<PaymentReport>('state/payment_reports/'); }
  paymentReport(id: string): PaymentReport {
    const r = this.ws.read<PaymentReport>(P.paymentReport(id));
    if (!r) throw notFound('Pago reportado');
    return r;
  }
  savePaymentReport(r: PaymentReport): void { this.ws.write(P.paymentReport(r.id), r); }

  loanRequests(): LoanRequest[] { return this.all<LoanRequest>('state/loan_requests/'); }
  loanRequest(id: string): LoanRequest {
    const r = this.ws.read<LoanRequest>(P.loanRequest(id));
    if (!r) throw notFound('Petición de préstamo');
    return r;
  }
  saveLoanRequest(r: LoanRequest): void { this.ws.write(P.loanRequest(r.id), r); }

  closings(): Closing[] { return this.all<Closing>('state/closings/').sort((a, b) => a.end.localeCompare(b.end)); }
  closing(id: string): Closing {
    const c = this.ws.read<Closing>(P.closing(id));
    if (!c) throw notFound('Cierre');
    return c;
  }
  saveClosing(c: Closing): void { this.ws.write(P.closing(c.id), c); }

  /** Ahorro regular del socio: aportes + dividendos capitalizados − retiros (el «Registro de cuenta»). */
  contributionBalance(memberId: string): string {
    const moves = this.savings(memberId).moves;
    const sign = (k: string): number => (k === 'APORTE' || k === 'DIVIDENDO' ? 1 : k === 'RETIRO' ? -1 : 0);
    return add(...moves.map((m) => (sign(m.kind) >= 0 ? (sign(m.kind) ? m.amount : '0') : `-${m.amount}`)));
  }
}
