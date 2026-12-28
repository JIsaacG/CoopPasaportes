import type { Closing, ClosingInput, ClosingRow, Member, OfficialFigures, SavingsMove } from '@coopasaportes/contracts';
import { asList, get, post } from './client';

export interface DividendLine { date: string; label: string; amount: string; days: number; interest: string }
export interface SavingsView {
  member_id: string; member_name: string; member_code: string; kind: 'SOCIO' | 'CLIENTE';
  balances: { regular: string; aportes: string; dividendos: string; retiros: string; aportaciones: string };
  rows: (SavingsMove & { balance: string; aportaciones_balance: string })[];
  open_period: { start: string; end: string; monthly_rate: string; estimate: string; detail: DividendLine[]; note: string } | null;
  closings: { closing_id: string; label: string; start: string; end: string; factor: string; theoretical: string; adjusted: string; official: string | null; detail: DividendLine[]; source: string }[];
}
/** GET /reports/contribution-income: reporte de ingresos por aportaciones de un año (apps/api/src/handlers/reports.ts). */
export interface ContributionIncome {
  fund: 'GENERAL' | ; year: number; from_month: number; to_month: number; years: number[];
  rows: { id: string; date: string; month: string; member_id: string; member_code: string; member_name: string; amount: string; folio: string | null; source: 'IMPORTADO' | 'SISTEMA' }[];
  months: { month: string; count: number; members: number; total: string }[];
  totals: { count: number; members: number; amount: string };
}
/** GET /reports/aportaciones-distribution: reparto provisional del aportaciones de un año (apps/api/src/handlers/reports.ts). */
export interface aportacionesDistribution {
  year: number; as_of: string; years: number[];
  totals: { saved: string; interest: string; pot: string; due: string; paid: string; principal: string; savers: number; deposits: number; loans: number; active_loans: number; rate_pct: string; per_thousand: string };
  account: { code: string; name: string; balance: string; matches: boolean } | null;
  savers: {
    member_id: string; member_code: string; member_name: string; saved: string; deposits: number; pct: string; interest: string; total: string;
    /** Meses con movimientos; `interest` es lo que generó lo ahorrado ese mes (null si ese mes se retiró más de lo depositado). */
    months: { month: string; deposits: number; deposited: string; withdrawn: string; saved: string; interest: string | null }[];
    moves: { date: string; kind: | ; amount: string; folio: string | null }[];
  }[];
  loans: InterestLoan[];
}
/** Un préstamo con lo pagado, lo que falta para cancelar (liquidación de hoy) y el interés generado = pagado + falta − prestado. */
export interface InterestLoan { id: string; number: string; product_code: string; member_id: string; member_code: string; member_name: string; status: string; disbursement_date: string; principal: string; paid: string; due: string; interest: string; last_due_date: string | null }
export type PlacedArea = 'general' | | 'spin-off';
/** GET /reports/loan-interest: intereses generados por los préstamos de un área otorgados en un año (apps/api/src/handlers/reports.ts). */
export interface LoanInterest {
  area: PlacedArea; year: number; as_of: string; years: number[]; loans: InterestLoan[];
  totals: { principal: string; paid: string; due: string; interest: string; loans: number; active_loans: number; members: number };
}
/** GET /reports/loans-placed: préstamos colocados (desembolsados) de un año (apps/api/src/handlers/reports.ts). */
export interface LoansPlaced {
  area: PlacedArea; year: number; from_month: number; to_month: number; years: number[];
  rows: { id: string; date: string; month: string; member_id: string; member_code: string; member_name: string; number: string; product_code: string; installments: number; amount: string; refinanced: string }[];
  months: { month: string; count: number; members: number; total: string }[];
  totals: { count: number; members: number; amount: string };
}
export type ClosingSummary = Omit<Closing, 'rows'> & { members: number; official_total: string | null };
export type ClosingPreview = Omit<Closing, 'id' | 'status' | 'source' | 'confirmed_at' | 'confirmed_by'> & { previous_end: string | null };

type Money = string;
interface BorrowerRow { member_id: string; member_code: string; name: string; kind: string; loans: number; balance: Money; interest: Money; accrued: Money; collected: Money }
export interface AnnualReport {
  period: { start: string; end: string; label: string; closing_id: string | null; source: string | null; official_source: string | null };
  resultados: {
    base: 'COBRADO' | 'CAUSADO'; ingresos_prestamos_causado: Money; ingresos_prestamos_cobrado: Money;
    ingresos_prestamos: Money; ingresos_general: Money; otros: { name: string; amount: Money }[]; total_ingresos: Money; gastos: { name: string; amount: Money }[]; total_gastos: Money; utilidad: Money;
    dividendos: Money | null; excedente: Money | null;
    official: Record<'ingresos_prestamos' | 'ingresos_general' | 'ingresos_otros' | 'total_ingresos' | 'gastos' | 'dividendos' | 'excedente', Money | null> | null;
  };
  balance: {
    date: string; socios_con_saldo: number;
    activos: { efectivo: Money | null; efectivo_fuente: string | null; cartera_regular: Money; cartera_general: Money; total: Money | null };
    pasivos: { ahorro_aportaciones: Money };
    patrimonio: { capital_social: Money; aportes_brutos: Money; retiros: Money; utilidades_capitalizadas: Money; no_identificados: Money | null; total: Money | null };
    official: Record<'efectivo_bancos' | 'cartera' | 'cartera_general' | 'capital_social' | 'patrimonio' | 'no_identificados', Money | null> | null;
  };
  cartera: { rows: BorrowerRow[]; total: Money; official_total: Money | null };
  ingresos_por_cliente: { base: string; rows: BorrowerRow[]; total: Money; total_accrued: Money; total_collected: Money };
  prestamos: { otorgados: number; monto_otorgado: Money; refinanciamientos: number; vigentes_al_cierre: number; por_producto: { code: string; n: number; amount: Money }[]; official_otorgados: number | null };
  composicion: {
    rows: { member_id: string; member_code: string; name: string; status: string; aportes_puros_acumulados: Money; capital_inicio: Money; aportes_periodo: Money; retiros_periodo: Money; dividendos_periodo: Money; capital_total: Money; aportaciones: Money }[];
    totals: { capital_total: Money; aportes_periodo: Money; dividendos_periodo: Money; aportes_puros: Money };
  };
  socios: { con_saldo_al_cierre: number; nuevos: number; retirados_en_el_periodo: number; official: number | null };
  dividendos: { factor: string; theoretical_total: Money; distributed: Money; rows: Omit<ClosingRow, 'detail'>[] } | null;
}
type EvoValues = { socios: number | null; capital_social: Money | null; prestamos_otorgados: number | null; ingresos_prestamos: Money | null; dividendos: Money | null; cartera: Money | null; patrimonio: Money | null };
export interface Evolution {
  points: { closing_id: string; label: string; start: string; end: string; source: string; system: EvoValues & { capital_acumulado: Money }; official: EvoValues | null }[];
  income_history: { label: string; amount: Money }[];
  years: number[];
}
export interface ImportReport {
  generated_at: string; cutoff: string; extracted_at: string; sources: Record<string, string>;
  counts: { socios: number; clientes: number; prestamos: number; prestamos_vigentes: number; excluidos: number; cierres: number };
  reconciliation: Record<string, { rows: { name: string; sheet: string | null; official: number; system: number; diff: number; explanation: string | null }[]; not_in_official: { sheet: string; system: number }[]; official_total: number; system_total: number }>;
  excluded: { sheet: string; block: number; title: string | null; principal: Money; reason: string }[];
  borrowers: { sheet: string; borrower: string; member_code: string; kind: string }[];
  warnings: string[];
  treasury: { base: Record<string, string>; net_flows_after_base: Money; balances: Record<string, Money>; note: string };
  general: { period: string; capital: number | null; interest: number | null; final: number | null }[];
  income_history: { label: string; amount: Money }[];
  not_imported: string[];
}

export const coopApi = {
  savings: (memberId: string) => get<SavingsView>(`/members/${memberId}/savings`),
  savingsWithdraw: (memberId: string, input: { kind: 'RETIRO' | ; amount: string; date: string; account_id: string; reason: string }, key: string) =>
    post<SavingsMove>(`/members/${memberId}/savings/withdraw`, input, key),
  liquidate: (memberId: string, input: { date: string; account_id: string; reason: string }, key: string) =>
    post<{ member: Member; interest: string; total: string; aportaciones: string }>(`/members/${memberId}/liquidate`, input, key),
  closings: async () => asList<ClosingSummary>(await get('/closings')),
  closingSuggest: () => get<{ start: string; end: string; label: string; previous: { id: string; label: string; end: string } | null }>('/closings/suggest'),
  closingPreview: (input: ClosingInput) => post<ClosingPreview>('/closings/preview', input),
  closingConfirm: (input: ClosingInput, key: string) => post<Closing>('/closings', input, key),
  closingGet: (id: string) => get<Closing>(`/closings/${id}`),
  annual: (q: { closing_id?: string; year?: number; start?: string; end?: string; basis?: string }) => get<AnnualReport>('/reports/annual', q as Record<string, string | number | undefined>),
  contributionIncome: (q: { fund: 'GENERAL' | ; year: number; from: number; to: number }) => get<ContributionIncome>('/reports/contribution-income', q),
  loansPlaced: (q: { area: PlacedArea; year: number; from: number; to: number }) => get<LoansPlaced>('/reports/loans-placed', q),
  aportacionesDistribution: (year: number) => get<aportacionesDistribution>('/reports/aportaciones-distribution', { year }),
  loanInterest: (area: PlacedArea, year: number) => get<LoanInterest>('/reports/loan-interest', { area, year }),
  evolution: () => get<Evolution>('/reports/evolution'),
  importReport: () => get<ImportReport>('/import/report')};
export type { OfficialFigures };
