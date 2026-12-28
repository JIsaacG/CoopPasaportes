import type { AuditEntry, JournalEntry, Loan, Member, Receipt } from '@coopasaportes/contracts';

export interface Accrual {
  through: string | null;
  interest_accrued: string;
  late_accrued: string;
}
export type LoanRec = Loan & {
  accrual: Accrual;
  approvals: string[];
  requested_by: string;
  closed_at: string | null;
  decision_reason: string | null;
  request: { disbursement_date: string; first_due_date: string | null };
};
export type ReceiptRec = Receipt & {
  journal_entry_id: string;
  /** journal_entry_id: el asiento espejo que revierte el del recibo. */
  reversal: { reason: string; by: string; at: string; command_id: string; journal_entry_id?: string } | null;
};
export interface IdemEntry {
  hash: string;
  command_id: string;
  committed_at: string;
  data: unknown;
}
export interface MemberIndex {
  doc_keys: Record<string, string>;
  rtn_keys: Record<string, string>;
}
export interface Counters {
  member: number;
  loan: number;
  receipt: Record<string, number>;
}
export interface EventRecord {
  id: string;
  type: string;
  actor: string;
  at: string;
  business_date: string;
  prev_rev: string;
  payload_hash: string;
  journal_entry_ids: string[];
  audit_ids: string[];
  idempotency_key: string | null;
}
export type { AuditEntry, JournalEntry, Member };
