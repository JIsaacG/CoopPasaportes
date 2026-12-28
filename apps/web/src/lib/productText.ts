import type { FeeRule, ProductVersion } from '@coopasaportes/contracts';
import { fractionToPercent } from './domain';
import { formatDate, formatMoney } from './format';

/** «0.12» -> «12 %». */
export function pct(fraction: string | null | undefined): string {
  if (fraction === null || fraction === undefined) return 'sin definir';
  try { return `${fractionToPercent(fraction)} %`; } catch { return fraction; }
}

/** Tasa en palabras: mensual sobre saldo para el método coopasaportes, anual para los demás. */
export function rateSentence(annual: string | null | undefined, basis?: string): string {
  if (annual === null || annual === undefined) return 'todavía sin definir';
  if (basis === 'MENSUAL_SALDO') return `${Number((Number(annual) / 12 * 100).toFixed(4))} % mensual sobre el saldo (${pct(annual)} al año)`;
  return `${pct(annual)} al año`;
}

/** Quita marcas internas del nombre, como «(demostración)». */
export const cleanName = (n: string): string => n.replace(/\s*\((demostraci[oó]n|prueba)\)/gi, '').trim();

/** Cuándo se cobra un gasto, en palabras. */
export function whenText(f: FeeRule): string {
  if (f.timing === 'DEDUCTED_AT_DISBURSEMENT') return 'se descuenta al entregar el dinero';
  if (f.timing === 'PER_INSTALLMENT') return 'se suma a cada cuota';
  return 'se cobra al final';
}

/** Una frase por gasto: «Gasto administrativo: 2 % del monto, se descuenta al entregar el dinero». */
export function feeSentence(f: FeeRule): string {
  const how = f.kind === 'PERCENT'
    ? `${pct(f.value)} ${f.base === 'OUTSTANDING' ? 'del saldo del préstamo' : 'del monto'}`
    : `${formatMoney(f.value)} fijos`;
  const min = f.min_amount && Number(f.min_amount) > 0 ? ` (mínimo ${formatMoney(f.min_amount)})` : '';
  return `${cleanName(f.name)}: ${how}${min}, ${whenText(f)}`;
}

export const activeFees = (p: ProductVersion): FeeRule[] => p.fees.filter((f) => f.enabled);

export function limitsSentence(p: ProductVersion): string {
  const single = p.repayment_frequency === 'SINGLE';
  const money = p.minimum_principal && p.maximum_principal ? `De ${formatMoney(p.minimum_principal)} hasta ${formatMoney(p.maximum_principal)}` : 'Montos sin definir';
  if (single) return `${money}, en un solo pago`;
  const n = p.minimum_installments && p.maximum_installments ? `, de ${p.minimum_installments} a ${p.maximum_installments} meses` : '';
  return `${money}${n}`;
}

export function lateSentence(p: ProductVersion): string {
  const l = p.late_interest;
  if (!l.enabled) return 'No cobra recargo por atraso';
  return `Recargo por atraso: ${pct(l.annual_nominal_rate)} al año${l.grace_days ? `, después de ${l.grace_days} días de espera` : ''}`;
}

export function campaignSentence(p: ProductVersion): string | null {
  return p.campaign ? `Se puede pedir del ${formatDate(p.campaign.applications_open)} al ${formatDate(p.campaign.applications_close)}` : null;
}
