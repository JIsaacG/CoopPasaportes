import type { AmortMethod, FeeRule, Frequency, InterestBasis, ProductDraftInput, ProductVersion } from '@coopasaportes/contracts';
import { fractionToPercent, percentToFraction } from '../../lib/domain';
import { parseDecimalInput } from '../../lib/format';

/** Estado del formulario: todo como texto; porcentajes en % (no fracciones) para que el usuario escriba «12», no «0.12». */
export interface FeeForm {
  uid: string; code: string; codeTouched: boolean; name: string; kind: 'FIXED' | 'PERCENT'; value: string;
  base: 'PRINCIPAL' | 'OUTSTANDING'; timing: FeeRule['timing']; min: string; max: string; enabled: boolean; authRef: string;
}
export interface ProductForm {
  name: string; description: string; ratePct: string;
  minP: string; maxP: string; minN: string; maxN: string;
  freq: Frequency; method: AmortMethod; basis: InterestBasis;
  lateEnabled: boolean; lateRatePct: string; lateGrace: string; lateConcurrent: boolean;
  fees: FeeForm[]; maxLoans: string; guaranteePct: string; docs: string;
  campaignOn: boolean; cYear: string; cOpen: string; cClose: string; cFinal: string;
}

const safePct = (f: string | null): string => { if (f === null) return ''; try { return fractionToPercent(f); } catch { return f; } };

export function feeToForm(f: FeeRule): FeeForm {
  return {
    uid: crypto.randomUUID(), code: f.code, codeTouched: true, name: f.name, kind: f.kind, value: f.kind === 'PERCENT' ? safePct(f.value) : f.value,
    base: f.base, timing: f.timing, min: f.min_amount ?? '', max: f.max_amount ?? '', enabled: f.enabled, authRef: f.authorization_ref ?? ''};
}
export function toForm(p: ProductVersion): ProductForm {
  return {
    name: p.name, description: p.description, ratePct: safePct(p.annual_nominal_rate),
    minP: p.minimum_principal ?? '', maxP: p.maximum_principal ?? '', minN: p.minimum_installments?.toString() ?? '', maxN: p.maximum_installments?.toString() ?? '',
    freq: p.repayment_frequency, method: p.amortization_method, basis: p.interest_basis,
    lateEnabled: p.late_interest.enabled, lateRatePct: safePct(p.late_interest.annual_nominal_rate), lateGrace: p.late_interest.grace_days?.toString() ?? '',
    lateConcurrent: p.late_interest.allow_concurrent_ordinary_interest,
    fees: p.fees.map(feeToForm), maxLoans: p.max_active_loans_per_member?.toString() ?? '', guaranteePct: safePct(p.guarantee_pct_of_contributions),
    docs: p.required_documents.join('\n'),
    campaignOn: p.campaign !== null, cYear: p.campaign?.year.toString() ?? String(new Date().getFullYear()),
    cOpen: p.campaign?.applications_open ?? '', cClose: p.campaign?.applications_close ?? '', cFinal: p.campaign?.final_due_date ?? ''};
}
export const emptyFee = (): FeeForm => ({
  uid: crypto.randomUUID(), code: '', codeTouched: false, name: '', kind: 'PERCENT', value: '', base: 'PRINCIPAL',
  timing: 'DEDUCTED_AT_DISBURSEMENT', min: '', max: '', enabled: true, authRef: ''});
export const codeFromName = (n: string): string => n.normalize('NFD').replace(/[̀-ͯ]/g, '').toUpperCase().replace(/[^A-Z0-9]+/g, '_').replace(/^_+|_+$/g, '').slice(0, 24);

export type FormErrors = Record<string, string>;

const pctToFraction = (s: string, field: string, errs: FormErrors, max = 100): string | null => {
  const t = s.trim().replace(',', '.');
  if (t === '') return null;
  if (!/^\d+(\.\d+)?$/.test(t)) { errs[field] = 'Ingrese un número, por ejemplo 12 o 12.5'; return null; }
  if (Number(t) > max) { errs[field] = `No puede superar ${max} %`; return null; }
  return percentToFraction(t);
};
const optInt = (s: string, field: string, errs: FormErrors): number | null => {
  if (s.trim() === '') return null;
  if (!/^\d+$/.test(s.trim()) || Number(s) <= 0) { errs[field] = 'Entero mayor que cero'; return null; }
  return Number(s);
};
const optMoney = (s: string, field: string, errs: FormErrors, positive = true): string | null => {
  if (s.trim() === '') return null;
  const d = parseDecimalInput(s);
  if (!d || (positive && Number(d) <= 0)) { errs[field] = positive ? 'Importe mayor que cero' : 'Importe inválido'; return null; }
  return d;
};

/** Valida y convierte el formulario al cuerpo de la API (fracciones decimales como cadenas). */
export function fromForm(f: ProductForm, base: ProductVersion): { input: ProductDraftInput; errors: FormErrors } {
  const errors: FormErrors = {};
  if (f.name.trim().length < 2) errors.name = 'Ingrese un nombre';
  const rate = pctToFraction(f.ratePct, 'rate', errors);
  const minP = optMoney(f.minP, 'minP', errors);
  const maxP = optMoney(f.maxP, 'maxP', errors);
  if (minP && maxP && Number(minP) > Number(maxP)) errors.maxP = 'El máximo debe ser mayor o igual al mínimo';
  const minN = optInt(f.minN, 'minN', errors);
  const maxN = optInt(f.maxN, 'maxN', errors);
  if (minN && maxN && minN > maxN) errors.maxN = 'El máximo debe ser mayor o igual al mínimo';
  const lateRate = pctToFraction(f.lateRatePct, 'lateRate', errors);
  if (f.lateEnabled && lateRate === null && !errors.lateRate) errors.lateRate = 'Indique la tasa de mora';
  let grace: number | null = null;
  if (f.lateGrace.trim() !== '') { if (/^\d+$/.test(f.lateGrace.trim())) grace = Number(f.lateGrace); else errors.lateGrace = 'Entero de 0 o más'; }
  const maxLoans = optInt(f.maxLoans, 'maxLoans', errors);
  const guarantee = pctToFraction(f.guaranteePct, 'guarantee', errors);

  const seen = new Set<string>();
  const fees: FeeRule[] = f.fees.map((fe, i) => {
    const k = (n: string) => `fee.${i}.${n}`;
    const code = (fe.code || codeFromName(fe.name)).toUpperCase();
    if (fe.name.trim().length < 2) errors[k('name')] = 'Ingrese el nombre del gasto';
    if (code.length < 2 || !/^[A-Z0-9_]+$/.test(code)) errors[k('code')] = 'Código: letras mayúsculas, números y _';
    if (seen.has(code)) errors[k('code')] = 'Código duplicado'; seen.add(code);
    let value = '0';
    if (fe.value.trim() === '') errors[k('value')] = 'Indique el valor (puede ser 0)';
    else if (fe.kind === 'PERCENT') value = pctToFraction(fe.value, k('value'), errors) ?? '0';
    else { const d = parseDecimalInput(fe.value); if (!d) errors[k('value')] = 'Importe inválido'; else value = d; }
    const min = optMoney(fe.min, k('min'), errors, false);
    const max = optMoney(fe.max, k('max'), errors, false);
    if (min && max && Number(min) > Number(max)) errors[k('max')] = 'El máximo debe ser ≥ mínimo';
    if (fe.base === 'OUTSTANDING' && fe.timing !== 'PER_INSTALLMENT') errors[k('base')] = 'Saldo de capital solo aplica a gastos «En cada cuota»';
    if (fe.base === 'OUTSTANDING' && fe.kind === 'FIXED') errors[k('base')] = 'La base solo aplica a gastos porcentuales';
    return {
      code, name: fe.name.trim(), kind: fe.kind, value, base: fe.base, timing: fe.timing, enabled: fe.enabled,
      ...(min !== null ? { min_amount: min } : {}), ...(max !== null ? { max_amount: max } : {}), ...(fe.authRef.trim() ? { authorization_ref: fe.authRef.trim() } : {})};
  });

  let campaign: ProductDraftInput['campaign'] = null;
  if (f.campaignOn) {
    if (!/^\d{4}$/.test(f.cYear)) errors.cYear = 'Año de 4 dígitos';
    if (!f.cOpen) errors.cOpen = 'Indique la apertura'; if (!f.cClose) errors.cClose = 'Indique el cierre'; if (!f.cFinal) errors.cFinal = 'Indique el vencimiento final';
    if (f.cOpen && f.cClose && f.cClose < f.cOpen) errors.cClose = 'El cierre no puede ser anterior a la apertura';
    if (f.cClose && f.cFinal && f.cFinal < f.cClose) errors.cFinal = 'El vencimiento no puede ser anterior al cierre';
    campaign = { year: Number(f.cYear), applications_open: f.cOpen, applications_close: f.cClose, final_due_date: f.cFinal };
  }

  const input: ProductDraftInput = {
    product_code: base.product_code, name: f.name.trim(), description: f.description.trim(), effective_from: base.effective_from, currency: 'HNL',
    annual_nominal_rate: rate, minimum_principal: minP, maximum_principal: maxP, minimum_installments: minN, maximum_installments: maxN,
    repayment_frequency: f.freq, amortization_method: f.method, interest_basis: f.basis,
    late_interest: { enabled: f.lateEnabled, annual_nominal_rate: lateRate, grace_days: grace, allow_concurrent_ordinary_interest: f.lateConcurrent },
    fees, max_active_loans_per_member: maxLoans, guarantee_pct_of_contributions: guarantee,
    required_documents: f.docs.split('\n').map((s) => s.trim()).filter(Boolean), campaign, approval_reference: base.approval_reference};
  return { input, errors };
}

/** Producto "en memoria" para vista previa y validación (no se envía al servidor). */
export function previewProduct(input: ProductDraftInput, base: ProductVersion): ProductVersion {
  return { ...base, ...input, description: input.description ?? '', fees: input.fees ?? [], required_documents: input.required_documents ?? [], campaign: input.campaign ?? null, effective_from: input.effective_from ?? null, currency: 'HNL' } as ProductVersion;
}
