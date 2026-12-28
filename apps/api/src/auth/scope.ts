import { PRODUCT_AREAS, productAccountIds, type CoopSettings, type ProductCode, type UserRecord } from '@coopasaportes/contracts';
import { forbidden } from '../errors.js';

const PRODUCT_LABEL: Record<ProductCode, string> = { NORMAL: 'Préstamo General', MORA: 'Préstamo General (reestructura por mora)', RAPIDO: 'General', aportaciones: 'aportaciones' };

/** ¿El usuario opera este producto? Sin alcance definido opera todos. */
export const inProductScope = (u: Pick<UserRecord, 'product_scope'>, code: ProductCode): boolean => !u.product_scope?.length || u.product_scope.includes(code);

/** Rechaza en el servidor una operación sobre un producto fuera del alcance de la cuenta (no basta con ocultarla en la web). */
export function assertProductScope(u: Pick<UserRecord, 'product_scope'>, code: ProductCode, action: string): void {
  if (inProductScope(u, code)) return;
  const areas = PRODUCT_AREAS.filter((a) => a.products.some((p) => u.product_scope?.includes(p))).map((a) => a.label);
  throw forbidden(`Su cuenta opera solo ${areas.join(' y ') || 'otros productos'}: no puede ${action} de ${PRODUCT_LABEL[code]}`);
}

/**
 * Cuenta de caja o banco por producto: una cuenta con alcance mueve el dinero de sus productos solo en la cuenta que
 * gerencia asignó a cada área (Configuración general › cuentas de cada producto, `portal_accounts`). Sin cuenta asignada
 * a esas áreas no se restringe. Las cuentas sin alcance (gerencia) usan cualquier cuenta.
 */
export function assertProductAccount(u: Pick<UserRecord, 'product_scope'>, settings: Pick<CoopSettings, 'portal_accounts'>, products: ProductCode[], accountId: string, action: string): void {
  const allowed = productAccountIds(settings.portal_accounts, u.product_scope, products);
  if (!allowed || allowed.includes(accountId)) return;
  const areas = PRODUCT_AREAS.filter((a) => a.products.some((p) => products.includes(p)));
  throw forbidden(`Su cuenta solo puede ${action} en la cuenta de ${areas.map((a) => a.label).join(' o ')}`);
}

/* ───────── Lo que ve una cuenta por producto ─────────
 * El administrador de un producto consulta solo lo de su producto: sus préstamos, los recibos que tocan su producto, las
 * cuentas de caja de su área y sus reportes. Lo que es de toda la cooperativa (contabilidad, cierres, informe anual) no.
 * Afiliados y su ahorro sí los ve: cobra y registra a cualquier afiliado. Gerencia y las cuentas sin alcance ven todo.
 */
export const hasProductScope = (u: Pick<UserRecord, 'product_scope'>): boolean => Boolean(u.product_scope?.length);

const scopeLabel = (u: Pick<UserRecord, 'product_scope'>): string =>
  PRODUCT_AREAS.filter((a) => a.products.some((p) => u.product_scope?.includes(p))).map((a) => a.label).join(' y ') || 'otros productos';

/** Rechaza la consulta de algo que es de toda la cooperativa a una cuenta por producto. */
export function assertCoopWide(u: Pick<UserRecord, 'product_scope'>, what: string): void {
  if (hasProductScope(u)) throw forbidden(`Su cuenta opera solo ${scopeLabel(u)}: ${what} es de toda la cooperativa y lo consulta gerencia`);
}

/** Cuentas de caja o banco que ve: las asignadas a sus áreas en Configuración general. null = todas. */
export function visibleAccountIds(u: Pick<UserRecord, 'product_scope'>, settings: Pick<CoopSettings, 'portal_accounts'>): string[] | null {
  return productAccountIds(settings.portal_accounts, u.product_scope, u.product_scope ?? []);
}

/** Productos que toca un recibo: el de cada préstamo que cobra, la aportación (Cuenta General) y el aportaciones. */
export function receiptProducts(r: { allocations: { component: string; loan_id?: string | undefined }[] }, loanProduct: (loanId: string) => ProductCode | undefined): ProductCode[] {
  return [...new Set(r.allocations.flatMap((a): ProductCode[] => {
    if (a.loan_id) { const p = loanProduct(a.loan_id); return p ? [p] : []; }
    if (a.component === ) return [];
    if (a.component === 'CONTRIBUTION') return ['NORMAL'];
    return [];
  }))];
}

/** ¿Ve este recibo? Sin alcance, todos; con alcance, los que tocan alguno de sus productos. */
export function receiptInScope(u: Pick<UserRecord, 'product_scope'>, r: { allocations: { component: string; loan_id?: string | undefined }[] }, loanProduct: (loanId: string) => ProductCode | undefined): boolean {
  if (!hasProductScope(u)) return true;
  return receiptProducts(r, loanProduct).some((p) => inProductScope(u, p));
}
