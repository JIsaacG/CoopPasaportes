import { PRODUCT_ADMIN_PERMISSIONS, ROLE_PERMISSIONS, type Permission, type UserRecord } from '@coopasaportes/contracts';

/** Permisos del rol, más los del perfil de administrador de producto (OPERADOR con alcance) y los adicionales. */
export function effectivePermissions(u: Pick<UserRecord, 'role' | 'extra_permissions'> & { product_scope?: UserRecord['product_scope'] }): Permission[] {
  const productAdmin = u.role === 'OPERADOR' && Boolean(u.product_scope?.length);
  return [...new Set<Permission>([...ROLE_PERMISSIONS[u.role], ...(productAdmin ? PRODUCT_ADMIN_PERMISSIONS : []), ...u.extra_permissions])];
}

export type PermissionSpec = Permission | Permission[] | null;

/** `null` = solo autenticación; un arreglo = basta uno (OR). */
export function hasPermission(perms: Permission[], required: PermissionSpec): boolean {
  if (required === null) return true;
  const list = Array.isArray(required) ? required : [required];
  return list.some((p) => perms.includes(p));
}
