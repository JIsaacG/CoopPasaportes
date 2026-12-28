import type { ProductVersion } from '@coopasaportes/contracts';

/** Campos faltantes o inválidos que impiden activar la versión. Tasa 0 es válida; null no. */
export function validateProductForActivation(p: ProductVersion): string[] {
  const out: string[] = [];
  if (p.annual_nominal_rate == null) out.push('Tasa de interés pendiente de configurar');
  if (p.minimum_principal == null) out.push('Monto mínimo pendiente de configurar');
  if (p.maximum_principal == null) out.push('Monto máximo pendiente de configurar');
  if (p.minimum_installments == null) out.push('Plazo mínimo pendiente de configurar');
  if (p.maximum_installments == null) out.push('Plazo máximo pendiente de configurar');
  if (p.minimum_principal != null && p.maximum_principal != null && Number(p.minimum_principal) > Number(p.maximum_principal)) out.push('El monto mínimo supera al máximo');
  if (p.minimum_installments != null && p.maximum_installments != null && p.minimum_installments > p.maximum_installments) out.push('El plazo mínimo supera al máximo');
  if (p.interest_basis === 'PERIODIC_PRORATA' && p.repayment_frequency === 'SINGLE') out.push('Pago único requiere base ACT_365_FIXED');
  if (p.late_interest.enabled) {
    if (p.late_interest.annual_nominal_rate === null) out.push('Tasa de mora pendiente de configurar');
    if (p.late_interest.grace_days === null) out.push('Días de gracia de mora pendientes de configurar');
  }
  const codes = new Set<string>();
  for (const f of p.fees ?? []) {
    if (codes.has(f.code)) out.push(`Gasto duplicado: ${f.code}`);
    codes.add(f.code);
    if (f.kind === 'PERCENT' && Number(f.value) > 1) out.push(`Gasto ${f.code}: el porcentaje debe expresarse como fracción (máx. 1)`);
    if (f.min_amount !== undefined && f.max_amount !== undefined && Number(f.min_amount) > Number(f.max_amount)) out.push(`Gasto ${f.code}: mínimo mayor que máximo`);
    if (f.base === 'OUTSTANDING' && f.timing !== 'PER_INSTALLMENT') out.push(`Gasto ${f.code}: la base saldo solo aplica por cuota`);
  }
  if (p.product_code === && !p.campaign && p.interest_basis !== 'MENSUAL_SALDO') out.push('Campaña navideña pendiente de configurar');
  if (p.interest_basis === 'MENSUAL_SALDO' && p.repayment_frequency !== 'MONTHLY') out.push('El método coopasaportes es mensual');
  if (p.interest_basis === 'MENSUAL_SALDO' && p.fees.some((f) => f.enabled)) out.push('El método coopasaportes no lleva gastos descontados: el costo de transferencia se suma al monto');
  return out;
}
