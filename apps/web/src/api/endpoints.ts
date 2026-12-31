import type {
  CoopSettings, LendingMove, LendingView, Loan, Member, MemberDocKind, MemberDocMeta, MemberInput, PublicUser, ProductDraftInput, ProductVersion, Receipt, ReceiptInput,
  Simulation, TreasuryAccount, ContributionObligation, JournalEntry, AuditEntry, SimulateInput, MonthlyContribution, SelfAlert, SelfLoanDetail, SelfLoanSummary,
  PaymentReportDecisionInput, PaymentReportGroup, PaymentReportInput, PaymentReportStatus, PaymentReportView, AccountMovements,
  LoanRequestInput, LoanRequestStatus, LoanRequestView, SelfLoanProduct, ScheduleRow} from '@coopasaportes/contracts';
import { asList, del, get, post, put, setToken } from './client';
import type { Dashboard } from '../screens/Home';
import type { CashReport, ContribReport, PortfolioReport } from '../screens/Reports';
import type { SavingsView } from './coop';

type Obj = Record<string, unknown>;

export interface LoginResult { token: string; user: PublicUser; must_change_password?: boolean }
export interface LoanSummary {
  as_of: string; fees: string; late: string; interest: string; capital: string; outstanding: string; total_due: string; overdue_days: number; next_due: { due_date: string; payment: string } | null;
  /** Cuotas que quedan por pagar de cuántas tiene el calendario (p. ej. 3 de 10). Ausente en servidores anteriores. */
  installments?: { remaining: number; total: number };
  /** Préstamos coopasaportes: lo necesario para cancelar hoy, atraso según el pagaré y totales. */
  coop?: { payoff: string; arrears: string; overdue_installments: number; paid_total: string; interest_total: string;
    /** Cuota del pagaré vencida más vieja sin cubrir (para mostrarla); lo que se propone cobrar es `arrears`. Ausente en servidores anteriores. */
    oldest_due?: { n: number; due_date: string; amount: string } | null };
}
export interface ReceiptPrint { at: string; by: string; copy: number }
export interface ReceiptDocRow {
  kind: 'CONTRIBUTION' | 'LOAN'; amount: string; period?: string;
  loan?: { id: string; number: string; product_code: string; period: number | null; periods?: number[]; parts: { component: string; amount: string }[]; cuotas: { paid: number; total: number; settled: boolean } | null };
}
export interface ReceiptDocument {
  receipt: Receipt & { reversal?: { reason: string; at: string } | null };
  member: { id: string; code: string; name: string }; account: { code: string; name: string } | null; cashier: string;
  rows: ReceiptDocRow[]; prints: ReceiptPrint[];
  /** Recibo de la carga histórica: su recibo es el respaldo guardado en Hostinger, no el formato del sistema. */
  historical: boolean;
}
/** Sello de seguridad de un documento de préstamo (lo firma el servidor; ver apps/api/src/core/seal.ts). */
export type SealStage = 'SOLICITUD' | 'APROBACION' | 'DESEMBOLSO' | 'FINIQUITO';
export type LoanSeal = { stage: SealStage; code: string; seed: string; algorithm: string };
export type DocumentCheck = { valid: false } | {
  valid: true; stage: SealStage; loan_id: string; number: string; status: string; principal: string; installments: number;
  member_name: string; member_code: string; requested_at: string; approved_at: string | null; disbursed_at: string | null;
  closed_at: string | null; closed_reason: string | null;
};
/** Préstamo cancelado (ver apps/api/src/handlers/finiquitos.ts). */
export type FiniquitoSummary = {
  loan_id: string; number: string; product_code: string; principal: string;
  disbursement_date: string | null; closed_at: string; closed_reason: string | null; refinanced_by_number: string | null;
};
/** Datos del certificado de finiquito, con el sello de la etapa FINIQUITO. */
export type FiniquitoDoc = FiniquitoSummary & {
  issued_on: string; product_name: string; installments: number; purpose: string;
  member: { code: string; name: string; kind: 'SOCIO' | 'CLIENTE'; doc_number: string };
  paid: { capital: string; interest: string; fees: string; late: string; total: string };
  seal: LoanSeal;
};
/**
 * `delivery`: préstamo entregado por partes (aprobado, entregado, lo que falta). `plan`: en los préstamos coopasaportes, la tabla
 * que se cobra hoy (el pagaré con la cuota recalculada por los pagos distintos y por cada entrega).
 */
export type LoanView = Loan & {
  summary?: LoanSummary | null; member_name?: string; member_code?: string; guarantor_name?: string | null;
  delivery?: { approved: string; delivered: string; pending: string }; plan?: ScheduleRow[];
};
export interface MemberProfile {
  member: Member;
  contributions?: { confirmed?: string; committed_as_guarantee?: string; free?: string; pending_ordinary?: string; obligations?: ContributionObligation[] } | ContributionObligation[];
  credit?: Record<string, string | number>;
  loans?: LoanView[];
  receipts?: Receipt[];
  timeline?: AuditEntry[];
  [k: string]: unknown;
}
export function profileObligations(p: MemberProfile): ContributionObligation[] {
  const c = p.contributions;
  return Array.isArray(c) ? c : c?.obligations ?? [];
}
export interface PayoffQuote { total: string; parts: Record<string, string>; as_of?: string; [k: string]: unknown }
export interface UserRow { id: string; username: string; display_name: string; role: string; active: boolean; extra_permissions?: string[]; must_change_password?: boolean; created_at?: string; member_id?: string | null; product_scope?: string[] }
/** Resultado del correo con la contraseña temporal: la cuenta queda guardada aunque el correo falle. */
export type WelcomeMail = { sent: true; to: string } | { sent: false; to: string; error: string };
export type UserSaved = UserRow & { portal?: UserRow; welcome?: WelcomeMail };
export interface UserCreateInput {
  username: string; display_name: string; role: string; password?: string; member_id?: string; extra_permissions?: string[]; product_scope?: string[];
  portal_member_id?: string; portal_username?: string; welcome_email?: string;
}
/** Respuesta de GET /api/movements (ver apps/api/src/handlers/movements.ts). */
export interface MovementRow {
  audit_id: string; at: string; actor: string; action: string; label: string; areas: string[]; products: string[];
  member_code: string | null; reference: string | null; amount: string | null; own: boolean; reviewed: { by: string; at: string; note: string } | null;
}
/** Respuesta de GET /api/me/profile. */
export interface SelfProfile {
  expediente_complete: boolean;
  expediente_pending: string[];
  phone: string; phone_alt: string; email: string;
  address: string; department: string; municipality: string;
  birth_date: string | null; nationality: string;
  occupation: string; workplace: string; declared_income: string | null;
  reference_name: string; reference_phone: string; reference_relation: string;
}
/** Respuesta de GET /api/me/account (ver apps/api/src/handlers/self.ts). */
export interface SelfAccount {
  as_of: string;
  member: { code: string; name: string; kind: string; status: string; join_date: string | null };
  expediente_complete: boolean;
  expediente_pending: string[];
  savings: Pick<SavingsView, 'balances' | 'rows' | 'open_period' | 'closings'>;
  monthly: MonthlyContribution[];
  loans: SelfLoanSummary[];
  alerts: SelfAlert[];
}

/** Respuesta de GET /api/reminders (ver apps/api/src/handlers/reminders.ts). */
export interface ReminderRow {
  key: string; loan_id: string; loan_number: string; member_id: string; member_name: string; email: string; has_email: boolean;
  n: number; due_date: string; payment: string; days_left: number; days_before: number; arrears: string; sent_days: number[];
}
export interface ReminderSent { key: string; loan_id: string; loan_number: string; member_id: string; member_name: string; email: string; n: number; due_date: string; days_before: number; sent_at: string }
export interface ReminderRunInfo { at: string; business_date: string; sent: number; failed: number; without_email: number; trigger: 'cron' | 'manual' }
export interface RemindersStatus {
  today: string; days: number[]; cron: boolean; paused: string | null;
  smtp: { configured: boolean; from: string | null; host: string | null };
  upcoming: ReminderRow[]; recent: ReminderSent[]; last_run: ReminderRunInfo | null;
}
export interface ReminderJobResult {
  status: 'DONE' | 'PAUSED' | 'NO_SMTP'; message: string | null; run: ReminderRunInfo | null;
  errors: { loan_number: string; member_name: string; email: string; error: string }[];
}

export const api = {
  /* auth */
  login: (username: string, password: string) => post<LoginResult>('/auth/login', { username, password }),
  logout: () => post<unknown>('/auth/logout'),
  me: async () => {
    const r = await get<PublicUser | { user: PublicUser }>('/auth/me');
    return 'user' in r ? r.user : r;
  },
  changePassword: async (current_password: string, new_password: string, key: string) => {
    const r = await post<{ token?: string }>('/auth/change-password', { current_password, new_password }, key);
    // Con sesiones en la base, el cambio cierra todas las sesiones del usuario y la API entrega una nueva.
    if (r?.token) setToken(r.token);
    return r;
  },
  reauth: (password: string) => post<unknown>('/auth/reauth', { password }),
  activateCheck: (doc_number: string) => post<{ member_id: string; name: string }>('/auth/activate', { doc_number }),
  activateOtp: (doc_number: string, email: string) => post<{ sent: boolean; email_masked: string }>('/auth/activate/otp', { doc_number, email }),
  activateComplete: (doc_number: string, otp: string, password: string, email: string) => post<{ activated: boolean; username: string; display_name: string }>('/auth/activate/complete', { doc_number, otp, password, email }),
  unlockActivation: (memberId: string) => put<{ unlocked: boolean }>(`/members/${memberId}/unlock-activation`),
  syncStatus: () => get<Obj>('/sync/status'),

  /* afiliados */
  members: async (q?: string, status?: string) => asList<Member>(await get('/members', { q, status })),
  memberGet: (id: string) => get<Member>(`/members/${id}`),
  memberCreate: (input: Partial<MemberInput>, key: string) => post<Member>('/members', input, key),
  memberUpdate: (id: string, input: Partial<MemberInput>, key: string) => put<Member>(`/members/${id}`, input, key),
  memberActivate: (id: string, key: string) => post<Member>(`/members/${id}/activate`, {}, key),
  memberStatus: (id: string, status: string, reason: string, key: string) => post<Member>(`/members/${id}/status`, { status, reason }, key),
  memberProfile: (id: string) => get<MemberProfile>(`/members/${id}/profile`),
  memberDocGet: (id: string, kind: MemberDocKind) => get<MemberDocMeta & { kind: MemberDocKind; data_url: string }>(`/members/${id}/documents/${kind}`),
  memberDocUpload: (id: string, kind: MemberDocKind, data_url: string, key: string) => post<Member>(`/members/${id}/documents/${kind}`, { data_url }, key),
  memberDocDelete: (id: string, kind: MemberDocKind, key: string) => del<Member>(`/members/${id}/documents/${kind}`, key),
  generateObligations: (period: string, key: string) => post<Obj>('/contributions/generate', { period }, key),

  /* configuración */
  settingsGet: () => get<CoopSettings>('/settings'),
  settingsPut: (s: Partial<CoopSettings>, key: string) => put<CoopSettings>('/settings', s, key),
  reminders: () => get<RemindersStatus>('/reminders'),
  remindersRun: (key: string) => post<ReminderJobResult>('/reminders/run', {}, key),
  remindersTest: (to: string, key: string) => post<{ to: string }>('/reminders/test', { to }, key),

  /* productos */
  products: async () => asList<ProductVersion>(await get('/products')),
  productCreate: (input: ProductDraftInput, key: string) => post<ProductVersion>('/products', input, key),
  productUpdate: (id: string, input: ProductDraftInput, revision: number, key: string) => put<ProductVersion>(`/products/${id}`, { ...input, revision }, key),
  productNewVersion: (id: string, key: string) => post<ProductVersion>(`/products/${id}/new-version`, {}, key),
  productApprove: (id: string, approval_reference: string, key: string) => post<ProductVersion>(`/products/${id}/approve`, { approval_reference }, key),
  productActivate: (id: string, effective_from: string, key: string) => post<ProductVersion>(`/products/${id}/activate`, { effective_from }, key),
  productRetire: (id: string, reason: string, key: string) => post<ProductVersion>(`/products/${id}/retire`, { reason }, key),

  /* préstamos */
  simulate: (input: SimulateInput) => post<Simulation>('/loans/simulate', input),
  loans: async (status?: string, member_id?: string) => asList<LoanView>(await get('/loans', { status, member_id })),
  loanApply: (input: { product_id: string; member_id: string; principal: string; installments?: number; disbursement_date: string; first_due_date?: string; purpose: string; guarantor_member_id?: string; refinance_loan_ids?: string[]; loan_request_id?: string }, key: string) =>
    post<Loan>('/loans', input, key),
  loanGet: (id: string) => get<LoanView>(`/loans/${id}`),
  loanApprove: (id: string, note: string, key: string) => post<Loan>(`/loans/${id}/approve`, note ? { note } : {}, key),
  loanReject: (id: string, reason: string, key: string) => post<Loan>(`/loans/${id}/reject`, { reason }, key),
  /** Sin `amount` entrega todo lo aprobado; con `amount` entrega solo esa parte (préstamo entregado por partes). */
  loanDisburse: (id: string, account_id: string, key: string, amount?: string) => post<Loan>(`/loans/${id}/disburse`, amount ? { account_id, amount } : { account_id }, key),
  loanDraw: (id: string, account_id: string, amount: string, key: string) => post<Loan>(`/loans/${id}/draws`, { account_id, amount }, key),
  loanDrawReverse: (id: string, reason: string, key: string) => post<Loan>(`/loans/${id}/draws/reverse`, { reason }, key),
  loanDrawsClose: (id: string, reason: string, key: string) => post<Loan>(`/loans/${id}/draws/close`, { reason }, key),
  /* dinero para prestar (fondo por tipo de préstamo) */
  lending: () => get<LendingView>('/funds'),
  lendingMoves: async (account_id?: string) => asList<LendingMove>(await get('/funds/moves', { account_id })),
  loanPayoff: (id: string, date: string) => get<PayoffQuote>(`/loans/${id}/payoff`, { date }),
  loanSeal: (id: string) => get<LoanSeal>(`/loans/${id}/seal`),
  documentVerify: (code: string) => get<DocumentCheck>('/documents/verify', { code }),
  loanFiniquito: (id: string) => get<FiniquitoDoc>(`/loans/${id}/finiquito`),

  /* cobros */
  receiptCreate: (input: Omit<ReceiptInput, 'idempotency_key'>, key: string) => post<Receipt>('/receipts', input, key),
  receiptGet: (id: string) => get<Receipt>(`/receipts/${id}`),
  /** El recibo para verlo o reimprimirlo (persona, cuenta, quién cobró, conceptos e impresiones). */
  receiptDocument: (id: string) => get<ReceiptDocument>(`/receipts/${id}/document`),
  /** Deja en la bitácora que se imprimió: la primera es el original, las siguientes reimpresiones. */
  receiptPrint: (id: string) => post<ReceiptPrint>(`/receipts/${id}/print`, {}),
  receiptProof: (id: string) => get<MemberDocMeta & { data_url: string }>(`/receipts/${id}/proof`),
  receipts: async () => asList<Receipt>(await get('/receipts')),
  receiptsOf: async (memberId: string) => asList<Receipt>(await get('/receipts', { member_id: memberId })),
  receiptsPendingProof: async () => asList<Receipt>(await get('/receipts', { proof_pending: '1' })),
  receiptAttachProof: (id: string, proof_data_url: string, key: string) => post<Receipt>(`/receipts/${id}/proof`, { proof_data_url }, key),
  receiptReverse: (id: string, reason: string, key: string) => post<Receipt>(`/receipts/${id}/reverse`, { reason }, key),

  /* caja */
  accounts: async () => asList<TreasuryAccount>(await get('/accounts')),
  accountCreate: (input: { code: string; name: string; kind: 'CAJA' | 'BANCO'; opening_balance: string }, key: string) => post<TreasuryAccount>('/accounts', input, key),
  accountMerge: (input: { source_ids: string[]; code: string; name: string; kind: 'CAJA' | 'BANCO' }, key: string) => post<TreasuryAccount>('/accounts/merge', input, key),
  accountTransfer: (input: { from_id: string; to_id: string; amount: string; reason: string }, key: string) => post<{ from: TreasuryAccount; to: TreasuryAccount }>('/accounts/transfer', input, key),
  accountMovements: (id: string) => get<AccountMovements>(`/accounts/${encodeURIComponent(id)}/movements`),
  journal: async () => asList<JournalEntry>(await get('/journal')),

  /* paneles y reportes */
  dashboard: () => get<Dashboard>('/dashboard'),
  reportPortfolio: () => get<PortfolioReport>('/reports/portfolio'),
  reportCash: () => get<CashReport>('/reports/cash'),
  reportContributions: () => get<ContribReport>('/reports/contributions'),
  audit: async () => asList<AuditEntry>(await get('/audit')),
  users: async () => asList<UserRow>(await get('/users')),
  userCreate: (input: UserCreateInput, key: string) => post<UserSaved>('/users', input, key),
  userUpdate: (id: string, input: Partial<{ display_name: string; role: string; active: boolean; password: string; product_scope: string[]; send_temporary_to: string }>, key: string) => put<UserSaved>(`/users/${id}`, input, key),
  movements: (q: { pending?: boolean; area?: string } = {}) => get<{ rows: MovementRow[]; pending: number }>(`/movements?${new URLSearchParams({ ...(q.pending ? { pending: 'true' } : {}), ...(q.area ? { area: q.area } : {}) })}`),
  movementsReview: (input: { audit_ids: string[]; note?: string }, key: string) => post<{ reviewed: number }>('/movements/review', input, key),
  backupExport: () => get<unknown>('/backup/export'),

  /* pagos reportados desde el portal: bandeja del personal */
  paymentReports: async (status: PaymentReportStatus | 'TODOS' = 'PENDIENTE', group?: PaymentReportGroup) =>
    asList<PaymentReportView>(await get('/payment-reports', group ? { status, group } : { status })),
  paymentReportsOf: async (memberId: string) => asList<PaymentReportView>(await get('/payment-reports', { status: 'TODOS', member_id: memberId })),
  paymentReportProof: (id: string) => get<ReportProof>(`/payment-reports/${id}/proof`),
  paymentReportDecide: (id: string, input: PaymentReportDecisionInput, key: string) => post<PaymentReportView>(`/payment-reports/${id}/decide`, input, key),

  /* peticiones de préstamo del portal: bandeja del personal */
  loanRequests: async (status: LoanRequestStatus | 'TODAS' = 'PENDIENTE') => asList<LoanRequestView>(await get('/loan-requests', { status })),
  loanRequestGet: (id: string) => get<LoanRequestView>(`/loan-requests/${id}`),
  loanRequestReject: (id: string, reason: string, key: string) => post<LoanRequestView>(`/loan-requests/${id}/reject`, { reason }, key),

  /* portal del socio (solo su cuenta) */
  myAccount: () => get<SelfAccount>('/me/account'),
  myProfile: () => get<SelfProfile>('/me/profile'),
  updateMyProfile: (data: Partial<SelfProfile>) => put<{ expediente_complete: boolean }>('/me/profile', data),
  myLoan: (id: string) => get<SelfLoanDetail>(`/me/loans/${id}`),
  myFiniquitos: async () => asList<FiniquitoSummary>(await get('/me/finiquitos')),
  myFiniquito: (id: string) => get<FiniquitoDoc>(`/me/finiquitos/${id}`),
  myPaymentReports: async () => asList<PaymentReportView>(await get('/me/payment-reports')),
  myPaymentReportProof: (id: string) => get<ReportProof>(`/me/payment-reports/${id}/proof`),
  /** Portal: el recibo de un pago suyo ya aprobado, para imprimir su copia. */
  myReceiptDocument: (id: string) => get<ReceiptDocument>(`/me/receipts/${id}/document`),
  myPaymentReport: (input: Omit<PaymentReportInput, 'idempotency_key'>, key: string) => post<PaymentReportView>('/me/payment-reports', input, key),
  myLoanProducts: async () => asList<SelfLoanProduct>(await get('/me/loan-products')),
  myLoanSimulate: (input: { product_id: string; amount: string; installments?: number }) => post<Simulation>('/me/loan-requests/simulate', input),
  myLoanRequests: async () => asList<LoanRequestView>(await get('/me/loan-requests')),
  myLoanRequest: (input: Omit<LoanRequestInput, 'idempotency_key'>, key: string) => post<LoanRequestView>('/me/loan-requests', input, key)};
/** Comprobante de un pago reportado, donde esté hoy (pendientes, carpeta oficial o pagos_rechazados). */
export type ReportProof = { path: string; content_type: string; size: number; uploaded_at: string; data_url: string };
