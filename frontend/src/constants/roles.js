export const ROLES = Object.freeze({
  LEARNER: 'learner',
  SALES_MANAGER: 'sales_manager',
  PRODUCT_ADMIN: 'product_admin',
  SUPER_ADMIN: 'super_admin',
});

/** Where each role lands after login. */
export function homePathFor(role) {
  if (role === ROLES.SUPER_ADMIN || role === ROLES.PRODUCT_ADMIN) return '/admin';
  if (role === ROLES.SALES_MANAGER) return '/manager';
  return '/learn';
}
