import { productAccountIds, type ProductCode } from '@coopasaportes/contracts';
import { useAuth } from '../auth';

/**
 * Cuenta por producto (administrador de aportaciones, Cuenta General o General): qué productos opera y en qué cuentas de caja
 * mueve el dinero. Solo ordena lo que se muestra; el servidor rechaza lo que quede fuera (auth/scope.ts).
 */
export function useProductScope() {
  const { user, coop } = useAuth();
  const scope = user?.product_scope ?? [];
  return {
    /** Administrador de un producto: ve solo lo de su producto. */
    productAdmin: user?.role === 'OPERADOR' && scope.length > 0,
    inScope: (p: ProductCode): boolean => !scope.length || scope.includes(p),
    /** Las cuentas donde puede entrar o salir el dinero de estos productos (todas si no hay restricción). */
    accountsFor: <T extends { id: string }>(accounts: T[], products: ProductCode[]): T[] => {
      const ids = productAccountIds(coop.portalAccounts, scope, products);
      return ids ? accounts.filter((a) => ids.includes(a.id)) : accounts;
    }};
}
