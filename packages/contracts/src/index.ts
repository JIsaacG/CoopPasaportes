import { z } from 'zod';

/* ───────── Primitivas ───────── */
/** Importes y tasas SIEMPRE como cadenas decimales ("10000.00", "0.12"). Nunca number. */
export const Dec = z.string().regex(/^-?\d+(\.\d+)?$/, 'Decimal inválido');
export const PosMoney = Dec.refine((v) => Number(v) > 0, 'Debe ser mayor que cero');
export const NonNegDec = Dec.refine((v) => Number(v) >= 0, 'No puede ser negativo');
export const IsoDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Fecha YYYY-MM-DD');
export const Uuid = z.string().min(8);

/** NORMAL = préstamo general (único producto de crédito de COOPASAPORTES). */
export const ProductCode = z.enum(['NORMAL']);
export type ProductCode = z.infer<typeof ProductCode>;

/**
 * Cuentas por producto. COOPASAPORTES solo tiene un área: Préstamo General (incluye aportaciones).
 * Un usuario sin alcance (lista vacía o ausente) opera todos los productos.
 */
export const PRODUCT_AREAS = [
  { id: 'PRESTAMO_GENERAL', label: 'Préstamo General', products: ['NORMAL'], profile: 'Administrador', covers: 'aportaciones y préstamos' }] as const satisfies readonly { id: string; label: string; products: readonly ProductCode[]; profile: string; covers: string }[];

/** Áreas que cubre un alcance por producto (una cuenta puede administrar varias). Vacío = ninguna en particular (opera todas). */
export const areasOfScope = (scope: readonly ProductCode[] | undefined | null) =>
  scope?.length ? PRODUCT_AREAS.filter((a) => a.products.some((p) => scope.includes(p))) : [];

/**
 * Cuentas de caja o banco donde una cuenta con alcance mueve el dinero de estos productos: la que gerencia asignó a cada
 * área (`settings.portal_accounts`). null = sin restricción (cuenta sin alcance, o áreas sin cuenta asignada).
 */
export function productAccountIds(
  portalAccounts: Partial<Record<(typeof PRODUCT_AREAS)[number]['id'], string>> | undefined,
  scope: readonly ProductCode[] | undefined | null,
  products: readonly ProductCode[],
): string[] | null {
  if (!scope?.length) return null;
  const ids = PRODUCT_AREAS.filter((a) => a.products.some((p) => products.includes(p))).map((a) => portalAccounts?.[a.id]).filter((id): id is string => Boolean(id));
  return ids.length ? ids : null;
}

/** Nombre del perfil que ve la administración: rol más las áreas que administra. */
export function profileLabel(role: Role, scope?: readonly ProductCode[] | null): string {
  const areas = areasOfScope(scope);
  if (role === 'OPERADOR') return areas.length ? areas.map((a) => a.profile).join(' y ') : 'Operador';
  const base = ROLE_LABELS[role];
  return areas.length ? `${base} (${areas.map((a) => a.label).join(' y ')})` : base;
}
/** Producto al que pertenece cada tipo de movimiento que no es de un préstamo. */
export const MOVEMENT_PRODUCT = { CONTRIBUTION: 'NORMAL' } as const satisfies Record<string, ProductCode>;

/* ───────── Roles y usuarios ───────── */
/** SOCIO = el propio afiliado: solo consulta SU cuenta (aportaciones, préstamos). La cuenta la crea la administración. */
export const Role = z.enum(['GERENTE', 'OPERADOR', 'CONSULTA', 'ADMIN_TECNICO', 'SOCIO']);
export type Role = z.infer<typeof Role>;
/** OPERADOR con alcance por producto se muestra como «Administrador …» de su área (ver `profileLabel`). */
export const ROLE_LABELS: Record<Role, string> = {
  GERENTE: 'Gerente (administrador general)',
  OPERADOR: 'Administrador',
  CONSULTA: 'Consulta',
  ADMIN_TECNICO: 'Administrador técnico',
  SOCIO: 'Socio: solo consulta su cuenta'};

export const Permission = z.enum([
  'members.read', 'members.write', 'members.activate',
  'contributions.write', 'receipts.write',
  'loans.read', 'loans.request', 'loans.approve', 'loans.disburse',
  'products.read', 'products.write', 'products.approve',
  'settings.write', 'treasury.read', 'treasury.write',
  'reports.read', 'audit.read', 'users.manage', 'backup.read', 'reverse.write',
  'movements.review',
  'self.read']);
export type Permission = z.infer<typeof Permission>;

export const ROLE_PERMISSIONS: Record<Role, Permission[]> = {
  GERENTE: [...Permission.options].filter((p) => p !== 'users.manage' && p !== 'self.read') as Permission[],
  OPERADOR: ['members.read', 'members.write', 'contributions.write', 'receipts.write', 'loans.read', 'loans.request', 'products.read', 'treasury.read', 'reports.read'],
  CONSULTA: ['members.read', 'loans.read', 'products.read', 'treasury.read', 'reports.read', 'audit.read', 'movements.review'],
  ADMIN_TECNICO: ['users.manage', 'backup.read', 'audit.read', 'products.read'],
  SOCIO: ['self.read']};
export const PRODUCT_ADMIN_PERMISSIONS: Permission[] = ['loans.approve', 'loans.disburse', 'members.activate'];
export const ALL_PERMISSIONS: Permission[] = [...Permission.options];

export const UserRecord = z.object({
  id: Uuid,
  username: z.string().min(3),
  display_name: z.string(),
  role: Role,
  extra_permissions: z.array(Permission).default([]),
  password_hash: z.string(),
  active: z.boolean(),
  must_change_password: z.boolean().default(false),
  created_at: z.string(),
  member_id: z.string().nullable().optional(),
  product_scope: z.array(ProductCode).optional()});
export type UserRecord = z.infer<typeof UserRecord>;
export type PublicUser = { id: string; username: string; display_name: string; role: Role; permissions: Permission[]; member_id?: string | null; product_scope?: ProductCode[] };

/* ───────── Configuración: tasas y gastos administrativos ───────── */
export const PolicyStatus = z.enum(['DRAFT', 'APPROVED', 'ACTIVE', 'RETIRED']);
export type PolicyStatus = z.infer<typeof PolicyStatus>;
export const Frequency = z.enum(['MONTHLY', 'BIWEEKLY', 'SINGLE']);
export const AmortMethod = z.enum(['LEVEL_PAYMENT', 'CONSTANT_CAPITAL', 'BULLET']);
/** MENSUAL_SALDO: interés mensual sobre el saldo; el interés no pagado se capitaliza. La tasa se guarda anual = mensual × 12. */
export const InterestBasis = z.enum(['PERIODIC_PRORATA', 'ACT_365_FIXED', 'MENSUAL_SALDO']);
export type Frequency = z.infer<typeof Frequency>;
export type AmortMethod = z.infer<typeof AmortMethod>;
export type InterestBasis = z.infer<typeof InterestBasis>;

export const FeeRule = z.object({
  code: z.string().min(2).max(24).regex(/^[A-Z0-9_]+$/),
  name: z.string().min(2),
  kind: z.enum(['FIXED', 'PERCENT']),
  value: NonNegDec,
  base: z.enum(['PRINCIPAL', 'OUTSTANDING']).default('PRINCIPAL'),
  timing: z.enum(['DEDUCTED_AT_DISBURSEMENT', 'PER_INSTALLMENT', 'AT_MATURITY']),
  min_amount: NonNegDec.optional(),
  max_amount: NonNegDec.optional(),
  enabled: z.boolean().default(true),
  authorization_ref: z.string().optional()});
export type FeeRule = z.infer<typeof FeeRule>;

export const LateInterest = z.object({
  enabled: z.boolean(),
  annual_nominal_rate: NonNegDec.nullable(),
  grace_days: z.number().int().min(0).nullable(),
  allow_concurrent_ordinary_interest: z.boolean().default(false)});
export type LateInterest = z.infer<typeof LateInterest>;

export const Campaign = z.object({
  year: z.number().int(),
  applications_open: IsoDate,
  applications_close: IsoDate,
  final_due_date: IsoDate});

export const ProductVersion = z.object({
  id: Uuid,
  product_code: ProductCode,
  version: z.number().int().positive(),
  name: z.string().min(2),
  description: z.string().default(''),
  status: PolicyStatus,
  effective_from: IsoDate.nullable(),
  currency: z.literal('HNL').default('HNL'),
  annual_nominal_rate: NonNegDec.nullable(),
  minimum_principal: PosMoney.nullable(),
  maximum_principal: PosMoney.nullable(),
  minimum_installments: z.number().int().positive().nullable(),
  maximum_installments: z.number().int().positive().nullable(),
  repayment_frequency: Frequency,
  amortization_method: AmortMethod,
  interest_basis: InterestBasis,
  late_interest: LateInterest,
  fees: z.array(FeeRule).default([]),
  max_active_loans_per_member: z.number().int().positive().nullable(),
  guarantee_pct_of_contributions: NonNegDec.nullable(),
  required_documents: z.array(z.string()).default([]),
  campaign: Campaign.nullable().default(null),
  approval_reference: z.string().nullable(),
  created_by: z.string(),
  created_at: z.string(),
  approved_by: z.string().nullable().default(null),
  revision: z.number().int().default(1)});
export type ProductVersion = z.infer<typeof ProductVersion>;

export const ProductDraftInput = ProductVersion.omit({
  id: true, version: true, status: true, created_by: true, created_at: true, approved_by: true, revision: true}).partial({ description: true, fees: true, required_documents: true, campaign: true, currency: true, effective_from: true });
export type ProductDraftInput = z.infer<typeof ProductDraftInput>;

/** Configuración general de la cooperativa. */
export const CoopSettings = z.object({
  name: z.string(),
  legal_id: z.string().nullable(),
  currency: z.literal('HNL'),
  timezone: z.string(),
  max_active_members: z.number().int().positive().nullable(),
  contribution_amount: NonNegDec.nullable(),
  contribution_day: z.number().int().min(1).max(31),
  test_environment: z.boolean(),
  require_dual_approval_above: NonNegDec.nullable(),
  coop_rules: z.object({
    non_member_max_principal: NonNegDec,
    guarantor_savings_pct: NonNegDec,
    member_only_from: NonNegDec,
    payment_grace_days: z.number().int().min(0).max(28),
    dividend_monthly_rate: NonNegDec,
    income_basis: z.enum(['COBRADO', 'CAUSADO']).default('COBRADO')}).optional(),
  banner: z.string().optional(),
  demo_as_of: IsoDate.optional(),
  portal_accounts: z.object({ PRESTAMO_GENERAL: Uuid.optional() }).optional()});
export type CoopSettings = z.infer<typeof CoopSettings>;
export type ProductAreaId = (typeof PRODUCT_AREAS)[number]['id'];
export const areaOf = (code: ProductCode): ProductAreaId => PRODUCT_AREAS.find((a) => (a.products as readonly ProductCode[]).includes(code))!.id;

/* ───────── Afiliados ───────── */
export const MemberStatus = z.enum(['BORRADOR', 'ACTIVO', 'SUSPENDIDO', 'RETIRO_EN_TRAMITE', 'RETIRADO', 'FALLECIDO']);
export type MemberStatus = z.infer<typeof MemberStatus>;
export const MemberInput = z.object({
  first_names: z.string().min(1),
  last_names: z.string().min(1),
  doc_type: z.enum(['DNI', 'PASAPORTE', 'CARNET_RESIDENTE', 'OTRO']).default('DNI'),
  doc_number: z.string().min(3),
  rtn: z.string().nullable().default(null),
  birth_date: IsoDate.nullable().default(null),
  nationality: z.string().default('Hondureña'),
  occupation: z.string().default(''),
  address: z.string().default(''),
  department: z.string().default(''),
  municipality: z.string().default(''),
  phone: z.string().default(''),
  phone_alt: z.string().default(''),
  email: z.string().default(''),
  workplace: z.string().default(''),
  declared_income: NonNegDec.nullable().default(null),
  reference_name: z.string().default(''),
  reference_phone: z.string().default(''),
  reference_relation: z.string().default(''),
  join_date: IsoDate.nullable().default(null),
  /** SOCIO aporta y recibe dividendos; CLIENTE solo tiene préstamos (necesita un socio aval). */
  kind: z.enum(['SOCIO', 'CLIENTE']).default('SOCIO'),
  resolution_ref: z.string().default(''),
  notes: z.string().default(''),
  synthetic: z.boolean().default(true)});
export type MemberInput = z.infer<typeof MemberInput>;
export const MemberDocKind = z.enum(['PHOTO', 'DNI_FRONT', 'DNI_BACK', 'RTN']);
export type MemberDocKind = z.infer<typeof MemberDocKind>;
export const MEMBER_DOC_LABELS: Record<MemberDocKind, string> = {
  PHOTO: 'Foto tamaño carnet', DNI_FRONT: 'Identidad (frente)', DNI_BACK: 'Identidad (reverso)', RTN: 'RTN'};
export const MEMBER_DOC_MAX_CHARS = 3_000_000;
export const MemberDocUpload = z.object({
  data_url: z.string().max(MEMBER_DOC_MAX_CHARS, 'La imagen es demasiado grande').regex(/^data:image\/(jpeg|png|webp);base64,[A-Za-z0-9+/]+={0,2}$/, 'Formato de imagen no admitido (JPG, PNG o WEBP)')});
export type MemberDocMeta = { content_type: string; size: number; uploaded_at: string; uploaded_by: string; path?: string };

/* ───────── Carpeta de cada socio (adjuntos) ─────────
 * <codigo>_<nombre>/
 *   expediente/                      foto, identidad (frente y reverso), RTN
 *   aportaciones/                    comprobantes de aportaciones
 *   prestamos/general/<numero>/      comprobantes de los pagos de cada préstamo
 */
export const folderSlug = (s: string, max = 40): string =>
  s.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/[^a-z0-9]+/g, '_').slice(0, max).replace(/^_+|_+$/g, '') || 'x';
export const LOAN_FOLDER: Record<ProductCode, string> = { NORMAL: 'general' };
export const MEMBER_DOC_FILE: Record<MemberDocKind, string> = { PHOTO: 'foto', DNI_FRONT: 'dni_frente', DNI_BACK: 'dni_reverso', RTN: 'rtn' };
export const FILE_EXT: Record<string, string> = { 'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp', 'application/pdf': 'pdf' };
export const memberFolder = (m: Pick<Member, 'code' | 'first_names' | 'last_names'>): string =>
  `${folderSlug(m.code, 24)}_${folderSlug(`${m.first_names} ${m.last_names}`)}`;
export type ProofPlace = { area: 'aportaciones' } | { area: 'prestamos'; product: ProductCode; loan: string };
export function proofPlace(allocations: Pick<ReceiptAllocation, 'loan_id' | 'component'>[], loanOf: (id: string) => { product_code: ProductCode; number: string }): ProofPlace {
  const loanId = allocations.find((a) => a.loan_id)?.loan_id;
  if (loanId) { const l = loanOf(loanId); return { area: 'prestamos', product: l.product_code, loan: l.number }; }
  return { area: 'aportaciones' };
}
export function receiptProofRel(who: string, place: ProofPlace, date: string, folio: string, contentType: string): string {
  const [dir, tag] = place.area === 'aportaciones'
    ? ['aportaciones', 'aportacion']
    : [`prestamos/${LOAN_FOLDER[place.product]}/${folderSlug(place.loan, 24)}`, `prestamo_${LOAN_FOLDER[place.product]}_${folderSlug(place.loan, 24)}`];
  return `${dir}/${who}_${tag}_${date}_${folderSlug(folio, 24)}.${FILE_EXT[contentType] ?? 'bin'}`;
}
export const memberDocRel = (who: string, kind: MemberDocKind, contentType: string): string =>
  `expediente/${who}_${MEMBER_DOC_FILE[kind]}.${FILE_EXT[contentType] ?? 'bin'}`;

export type Member = MemberInput & {
  id: string; code: string; status: MemberStatus; status_reason: string; doc_key: string; created_by: string; created_at: string; updated_at: string; revision: number;
  documents?: Partial<Record<MemberDocKind, MemberDocMeta>>;
};

/* ───────── Cuenta de aportaciones del socio (capital no retirable) ───────── */
export const SavingsKind = z.enum(['APORTE', 'RETIRO', 'DIVIDENDO']);
export type SavingsKind = z.infer<typeof SavingsKind>;
/** Movimiento de la cuenta del socio. `amount` siempre positivo; RETIRO resta (solo al retirarse de la cooperativa). */
export type SavingsMove = {
  id: string; member_id: string; date: string; kind: SavingsKind; amount: string; note: string; ref: string;
  source: 'IMPORTADO' | 'SISTEMA'; closing_id?: string; receipt_id?: string; command_id?: string;
};
export type SavingsAccount = { member_id: string; moves: SavingsMove[]; revision: number };
export const SavingsWithdrawInput = z.object({
  kind: z.literal('RETIRO'),
  amount: PosMoney,
  date: IsoDate,
  account_id: Uuid,
  reason: z.string().trim().min(3, 'Escriba el motivo (por ejemplo, el acta que lo autorizó)')});
export const MemberLiquidationInput = z.object({ date: IsoDate, account_id: Uuid, reason: z.string().trim().min(3, 'Indique el motivo del retiro') });

/* ───────── Cierre de período y dividendos ───────── */
export const ClosingInput = z.object({
  start: IsoDate,
  end: IsoDate,
  label: z.string().min(3),
  income_basis: z.enum(['COBRADO', 'CAUSADO']).optional(),
  other_income: z.array(z.object({ name: z.string().min(2), amount: NonNegDec })).default([]),
  expenses: z.array(z.object({ name: z.string().min(2), amount: NonNegDec })).default([])});
export type ClosingInput = z.infer<typeof ClosingInput>;
export type ClosingIncome = {
  loans: string; other: { name: string; amount: string }[]; total: string;
  basis?: 'COBRADO' | 'CAUSADO';
  loans_accrued?: string; loans_collected?: string;
  surpluses?: string;
};
export type ClosingRow = {
  member_id: string; member_code: string; member_name: string; opening: string; deposits: string; withdrawals: string;
  theoretical: string; adjusted: string; detail: { date: string; label: string; amount: string; days: number; interest: string }[];
  official?: string | null;
};
export type OfficialFigures = {
  source: string; members?: number; capital_social?: string; patrimonio?: string; cartera?: string;
  ingresos_prestamos?: string; ingresos_otros?: string; ingresos_total?: string; gastos?: string;
  dividendos?: string; excedente?: string; efectivo_bancos?: string; no_identificados?: string; prestamos_otorgados?: number;
};
export type Closing = {
  id: string; label: string; start: string; end: string; monthly_rate: string; status: 'BORRADOR' | 'CONFIRMADO';
  income: ClosingIncome; expenses: { name: string; amount: string }[]; utility: string;
  theoretical_total: string; factor: string; distributed: string; surplus: string; rows: ClosingRow[];
  source: 'IMPORTADO' | 'SISTEMA'; confirmed_at: string | null; confirmed_by: string | null;
  official?: OfficialFigures | null;
};

/* ───────── Caja y bancos ───────── */
export type TreasuryAccount = { id: string; code: string; name: string; kind: 'CAJA' | 'BANCO'; active: boolean; opening_balance: string; balance: string };
export type AccountMovement = {
  entry_id: string; date: string; description: string;
  amount_in: string; amount_out: string;
  source: 'RECIBO' | 'REVERSO_RECIBO' | 'DESEMBOLSO' | 'AHORRO' | 'OTRO';
  receipt: { id: string; folio: string; method: string; external_ref: string; reversed: boolean; has_proof: boolean; proof_pending: boolean } | null;
  member: { id: string; code: string; name: string | null; kind: 'SOCIO' | 'CLIENTE' } | null;
  proof_uploaded: { name: string; by_member: boolean; at: string } | null;
  registered_by: string | null;
};
export type AccountMovements = { account: TreasuryAccount; movements: AccountMovement[]; total_in: string; total_out: string };
export type PendingDelivery = { loan_id: string; number: string; member_id: string; member_name: string; product_code: string; approved: string; delivered: string; pending: string; last_draw_date: string; deadline: string };
export type LendingView = { accounts: TreasuryAccount[]; total: string; committed: string; available_after_committed: string; pending_deliveries: PendingDelivery[] };
export type LendingMove = { id: string; date: string; account_id: string; account_name: string; description: string; memo: string; delta: string };

/* ───────── Aportaciones ───────── */
export type ContributionObligation = { id: string; member_id: string; period: string /* YYYY-MM */; due_date: string; expected: string; paid: string; status: 'PENDIENTE' | 'PARCIAL' | 'PAGADA' };

/* ───────── Préstamos ───────── */
export const LoanStatus = z.enum(['SOLICITADO', 'EN_REVISION', 'APROBADO', 'RECHAZADO', 'DESISTIDO', 'APROBACION_VENCIDA', 'DESEMBOLSADO', 'CANCELADO_POR_PAGO', 'ANULADO']);
export type LoanStatus = z.infer<typeof LoanStatus>;

export type ScheduleRow = {
  n: number; due_date: string; opening_balance: string;
  capital: string; interest: string; fees: string; payment: string; closing_balance: string;
};
export type FeeLine = { code: string; name: string; amount: string; timing: FeeRule['timing'] };
export type Simulation = {
  principal: string; annual_nominal_rate: string; basis: InterestBasis; method: AmortMethod; frequency: Frequency;
  installments: number; first_due_date: string; disbursement_date: string;
  rows: ScheduleRow[];
  total_interest: string; total_fees: string; total_to_pay: string;
  fees_at_disbursement: FeeLine[]; net_disbursed: string;
  schedule_hash: string; algorithm_version: string;
};

export const SimulateInput = z.object({
  product_id: Uuid,
  principal: PosMoney,
  installments: z.number().int().positive().optional(),
  disbursement_date: IsoDate,
  first_due_date: IsoDate.optional(),
  rate_override: NonNegDec.optional()});
export type SimulateInput = z.infer<typeof SimulateInput>;

export const LoanApplicationInput = SimulateInput.extend({
  member_id: Uuid,
  purpose: z.string().min(2),
  idempotency_key: z.string().min(8),
  guarantor_member_id: Uuid.optional(),
  refinance_loan_ids: z.array(Uuid).optional(),
  loan_request_id: Uuid.optional()});

export const HistoricalLoanInput = z.object({
  product_id: Uuid,
  member_id: Uuid,
  guarantor_member_id: Uuid.optional(),
  principal: PosMoney,
  installments: z.number().int().positive(),
  disbursement_date: IsoDate,
  first_due_date: IsoDate.optional(),
  account_id: Uuid,
  purpose: z.string().min(2),
  idempotency_key: z.string().min(8)});
export type HistoricalLoanInput = z.infer<typeof HistoricalLoanInput>;
export type LoanSurplus = { date: string; amount: string; note: string; by: string; at: string };
export const LoanSurplusInput = z.object({ date: IsoDate, amount: PosMoney, note: z.string().trim().min(10, 'Explique el excedente (al menos 10 caracteres)').max(300) });
export const LoanDisburseInput = z.object({ account_id: z.string().min(1), amount: PosMoney.optional() });
export const LoanDrawInput = z.object({ account_id: z.string().min(1), amount: PosMoney });
export const LoanDrawReasonInput = z.object({ reason: z.string().trim().min(10, 'Explique el motivo (al menos 10 caracteres)').max(300) });
export const LoanVoidInput = z.object({ reason: z.string().trim().min(10, 'Explique el error (al menos 10 caracteres)').max(300) });

export type LoanContract = {
  product_id: string; product_code: ProductCode; product_version: number;
  rate: string; basis: InterestBasis; method: AmortMethod; frequency: Frequency;
  late_interest: LateInterest; fees: FeeRule[]; simulation: Simulation;
};
export type LoanLedgerLine = {
  n: number; due_date: string; opening: string; interest: string; paid: string; capital: string; closing: string;
  payments: { date: string; amount: string; ref: string }[]; note: string; source: 'IMPORTADO' | 'SISTEMA';
  drawn?: string;
};
export type LoanDraw = {
  id: string; seq: number; date: string; amount: string; account_id: string; period: number; entry_id: string; by: string; at: string;
  interest?: string;
  reversal?: { reason: string; by: string; at: string; entry_id: string } | null;
};
export type Loan = {
  id: string; number: string; member_id: string; product_id: string; product_code: ProductCode;
  status: LoanStatus; principal: string; installments: number; purpose: string;
  requested_at: string; approved_by: string | null; approved_at: string | null; disbursed_at: string | null; disbursement_date: string | null;
  disbursement_account_id: string | null;
  requested_by?: string; approvals?: string[];
  contract: LoanContract | null;
  schedule: ScheduleRow[];
  paid: { capital: string; interest: string; fees: string; late: string };
  guarantee_reserved: string;
  exceptions: { rule: string; reason: string; approver: string }[];
  revision: number;
  ledger?: LoanLedgerLine[];
  origin?: 'IMPORTADO' | 'SISTEMA';
  guarantor_member_id?: string | null;
  refinances?: { loan_id: string; number: string; amount: string }[];
  closed_reason?: string | null;
  refinanced_by?: string | null;
  import_meta?: { sheet?: string; block?: number; decisions?: string[]; surpluses?: LoanSurplus[] } | null;
  draws?: LoanDraw[];
  draws_closed?: { reason: string; by: string; at: string } | null;
};

/* ───────── Cobros / recibos ───────── */
export const ReceiptLineInput = z.discriminatedUnion('type', [
  z.object({ type: z.literal('CONTRIBUTION'), obligation_id: Uuid.optional(), amount: PosMoney }),
  z.object({ type: z.literal('LOAN'), loan_id: Uuid, amount: PosMoney, period: z.number().int().positive().max(600).optional(), historical_surplus: z.literal(true).optional() })]);
export const ProofDataUrl = z.string({ required_error: 'Adjunte el comprobante de pago' })
  .max(MEMBER_DOC_MAX_CHARS, 'El comprobante es demasiado grande')
  .regex(/^data:(image\/(jpeg|png|webp)|application\/pdf);base64,[A-Za-z0-9+/]+={0,2}$/, 'Adjunte el comprobante como imagen (PNG o JPG) o PDF');
export const ReceiptInput = z.object({
  member_id: Uuid,
  business_date: IsoDate,
  account_id: Uuid,
  method: z.enum(['EFECTIVO', 'DEPOSITO', 'TRANSFERENCIA', 'OTRO']),
  external_ref: z.string().default(''),
  lines: z.array(ReceiptLineInput).min(1),
  proof_data_url: ProofDataUrl.optional(),
  proof_pending_reason: z.string().trim().min(3, 'Indique por qué no hay comprobante').max(300).optional(),
  idempotency_key: z.string().min(8)});
export type ReceiptInput = z.infer<typeof ReceiptInput>;
export type ReceiptAllocation = { loan_id?: string; obligation_id?: string; component: 'CONTRIBUTION' | 'FEES' | 'LATE' | 'INTEREST' | 'CAPITAL' | 'SURPLUS'; amount: string; period?: number };
export const SURPLUS_LIMIT = '1.00';
export type Receipt = {
  id: string; folio: string; member_id: string; business_date: string; account_id: string; method: string; external_ref: string;
  total: string; allocations: ReceiptAllocation[]; created_by: string; created_at: string; reversed_by: string | null; command_id: string; revision_ref?: string;
  proof?: MemberDocMeta;
  proof_pending?: { reason: string; by: string; at: string };
};
export const proofIsPending = (r: Pick<Receipt, 'proof' | 'proof_pending' | 'reversed_by'>): boolean => Boolean(r.proof_pending && !r.proof && !r.reversed_by);

/* ───────── Pagos reportados desde el portal del socio ───────── */
export const PaymentReportKind = z.enum(['CUOTA', 'ABONO', 'APORTACION']);
export type PaymentReportKind = z.infer<typeof PaymentReportKind>;
export const PAYMENT_REPORT_KIND_LABELS: Record<PaymentReportKind, string> = {
  CUOTA: 'Cuota de préstamo', ABONO: 'Abono a préstamo', APORTACION: 'Aportación mensual'};
export const PaymentReportGroup = z.enum(['CREDITO', 'AHORRO']);
export type PaymentReportGroup = z.infer<typeof PaymentReportGroup>;
export const paymentReportGroup = (k: PaymentReportKind): PaymentReportGroup => (k === 'CUOTA' || k === 'ABONO' ? 'CREDITO' : 'AHORRO');
export const PaymentReportInput = z.object({
  kind: PaymentReportKind,
  loan_id: Uuid.optional(),
  obligation_id: z.string().min(3).max(80).optional(),
  amount: PosMoney,
  deposit_date: IsoDate,
  reference: z.string().trim().max(80, 'Máximo 80 caracteres').default(''),
  note: z.string().trim().max(300, 'Máximo 300 caracteres').default(''),
  proof_data_url: ProofDataUrl,
  idempotency_key: z.string().min(8)});
export type PaymentReportInput = z.infer<typeof PaymentReportInput>;
export const PaymentReportDecisionInput = z.discriminatedUnion('decision', [
  z.object({
    decision: z.literal('APROBAR'),
    amount: PosMoney.optional(),
    deposit_date: IsoDate.optional(),
    reason: z.string().trim().max(300).default('')}),
  z.object({ decision: z.literal('RECHAZAR'), reason: z.string().trim().min(3, 'Escriba el motivo del rechazo (el socio lo verá)').max(300) })]);
export type PaymentReportDecisionInput = z.infer<typeof PaymentReportDecisionInput>;
export type PaymentReportStatus = 'PENDIENTE' | 'APROBADO' | 'RECHAZADO';
export type PaymentReport = {
  id: string; member_id: string; kind: PaymentReportKind; product_code: ProductCode;
  loan_id: string | null; obligation_id: string | null; amount: string; deposit_date: string; reference: string; note: string;
  proof: { path: string; content_type: string; size: number; sha256: string };
  reported_by: string; reported_at: string;
  decision: { status: 'APROBADO' | 'RECHAZADO'; reason: string; receipt_id: string | null; path: string; by: string; at: string } | null;
};
export type PaymentReportView = PaymentReport & {
  status: PaymentReportStatus; member_code: string; member_name: string; loan_number: string | null; area: ProductAreaId;
  folio: string | null; receipt_total: string | null; receipt_date: string | null; decided_by_name: string | null;
};
export const paymentReportStatus = (r: Pick<PaymentReport, 'decision'>): PaymentReportStatus => r.decision?.status ?? 'PENDIENTE';

/* ───────── Peticiones de préstamo desde el portal del socio ───────── */
export const LoanRequestInput = z.object({
  product_id: Uuid,
  amount: PosMoney,
  installments: z.number().int().positive().max(600).optional(),
  purpose: z.string().trim().min(3, 'Cuéntenos para qué necesita el dinero').max(300, 'Máximo 300 caracteres'),
  note: z.string().trim().max(300, 'Máximo 300 caracteres').default(''),
  idempotency_key: z.string().min(8)});
export type LoanRequestInput = z.infer<typeof LoanRequestInput>;
export const LoanRequestSimulateInput = z.object({ product_id: Uuid, amount: PosMoney, installments: z.number().int().positive().max(600).optional() });
export const LoanRequestRejectInput = z.object({ reason: z.string().trim().min(3, 'Escriba el motivo (el socio lo verá)').max(300) });
export type LoanRequestStatus = 'PENDIENTE' | 'REGISTRADA' | 'RECHAZADA';
export type LoanRequest = {
  id: string; member_id: string; product_id: string; product_code: ProductCode; amount: string; installments: number; purpose: string; note: string;
  requested_by: string; requested_at: string;
  decision: { status: 'REGISTRADA' | 'RECHAZADA'; reason: string; loan_id: string | null; by: string; at: string } | null;
};
export type LoanRequestView = LoanRequest & {
  status: LoanRequestStatus; member_code: string; member_name: string; product_name: string; area: ProductAreaId;
  loan_number: string | null; loan_status: string | null; decided_by_name: string | null;
};
export const loanRequestStatus = (r: Pick<LoanRequest, 'decision'>): LoanRequestStatus => r.decision?.status ?? 'PENDIENTE';
export type SelfLoanProduct = {
  id: string; product_code: ProductCode; name: string; minimum_principal: string | null; maximum_principal: string | null;
  minimum_installments: number | null; maximum_installments: number | null; single_payment: boolean; annual_rate: string | null;
};

/* ───────── Portal del socio (rol SOCIO: solo su propia cuenta) ───────── */
export type InstallmentStatus = 'PAGADA' | 'PARCIAL' | 'VENCIDA' | 'EN_GRACIA' | 'PROXIMA' | 'PENDIENTE';
export type CalendarRow = { n: number; due_date: string; payment: string; status: InstallmentStatus; partial: boolean; days_late: number };
export type SelfAlert = { level: 'danger' | 'warning' | 'info'; code: 'LOAN_OVERDUE' | 'LOAN_GRACE' | 'LOAN_UPCOMING' | 'CONTRIBUTION_PENDING'; message: string; loan_id?: string };
export type MonthlyContribution = {
  period: string; aportes: string; retiros: string; dividendos: string; balance: string;
  expected: string | null; obligation_status: ContributionObligation['status'] | null;
};
export type SelfLoanSummary = {
  id: string; number: string; product_code: ProductCode; status: LoanStatus; principal: string; installments: number;
  disbursement_date: string | null; closed_reason: string | null;
  outstanding: string | null; overdue_days: number; arrears: string | null; payoff: string | null;
  next_due: { due_date: string; payment: string } | null;
  oldest_due?: { n: number; due_date: string; amount: string } | null;
  delivery?: { delivered: string; pending: string; draws: { date: string; amount: string }[] } | null;
};
export type SelfLoanDetail = SelfLoanSummary & {
  purpose: string; rate: string | null; basis: InterestBasis | null; method: AmortMethod | null; frequency: Frequency | null;
  total_interest: string | null; total_to_pay: string | null; net_disbursed: string | null;
  schedule: ScheduleRow[]; ledger: LoanLedgerLine[]; calendar: CalendarRow[];
  paid: Loan['paid']; guarantor_name: string | null; refinances: { number: string; amount: string }[];
};

/* ───────── Asientos y auditoría ───────── */
export type JournalLine = { account: string; debit: string; credit: string; memo?: string };
export type JournalEntry = { id: string; date: string; event_id: string; description: string; lines: JournalLine[]; reverses?: string; reversal_reason?: string };
export type AuditEntry = { id: string; at: string; actor: string; action: string; entity: string; entity_id: string; command_id: string; detail?: Record<string, unknown> };

/* ───────── API ───────── */
export const LoginInput = z.object({ username: z.string().min(1), password: z.string().min(1) });
export type ApiError = { code: string; message: string; fields?: Record<string, string> };
export type CommandResult<T> = { ok: true; data: T; command_id: string; revision: string; committed_at: string };

export const API_ROUTES = {
  login: 'POST /auth/login', logout: 'POST /auth/logout', me: 'GET /auth/me', changePassword: 'POST /auth/change-password',
  syncStatus: 'GET /sync/status',
  members: 'GET /members?q=&status=', memberCreate: 'POST /members', memberGet: 'GET /members/:id', memberUpdate: 'PUT /members/:id',
  memberActivate: 'POST /members/:id/activate', memberStatus: 'POST /members/:id/status', memberProfile: 'GET /members/:id/profile',
  generateObligations: 'POST /contributions/generate', settingsGet: 'GET /settings', settingsPut: 'PUT /settings',
  productsList: 'GET /products', productCreate: 'POST /products', productUpdate: 'PUT /products/:id', productNewVersion: 'POST /products/:id/new-version',
  productApprove: 'POST /products/:id/approve', productActivate: 'POST /products/:id/activate', productRetire: 'POST /products/:id/retire',
  simulate: 'POST /loans/simulate', loansList: 'GET /loans?status=&member_id=', loanApply: 'POST /loans', loanGet: 'GET /loans/:id',
  loanApprove: 'POST /loans/:id/approve', loanReject: 'POST /loans/:id/reject', loanDisburse: 'POST /loans/:id/disburse', loanPayoff: 'GET /loans/:id/payoff?date=',
  loanDraw: 'POST /loans/:id/draws', loanDrawReverse: 'POST /loans/:id/draws/reverse', loanDrawsClose: 'POST /loans/:id/draws/close',
  receiptCreate: 'POST /receipts', receiptGet: 'GET /receipts/:id', receiptsList: 'GET /receipts', receiptReverse: 'POST /receipts/:id/reverse',
  accounts: 'GET /accounts', accountCreate: 'POST /accounts', journal: 'GET /journal',
  dashboard: 'GET /dashboard', reportPortfolio: 'GET /reports/portfolio', reportCash: 'GET /reports/cash', reportContributions: 'GET /reports/contributions',
  savings: 'GET /members/:id/savings', savingsWithdraw: 'POST /members/:id/savings/withdraw', memberLiquidate: 'POST /members/:id/liquidate',
  closings: 'GET /closings', closingPreview: 'POST /closings/preview', closingConfirm: 'POST /closings', closingGet: 'GET /closings/:id',
  annualReport: 'GET /reports/annual?closing_id=', evolution: 'GET /reports/evolution',
  myAccount: 'GET /me/account', myLoan: 'GET /me/loans/:id',
  audit: 'GET /audit', users: 'GET /users', userCreate: 'POST /users', userUpdate: 'PUT /users/:id', backupExport: 'GET /backup/export'} as const;
