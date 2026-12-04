/** Five ranked roles (G1). Keep in step with backend/src/config/roles.js. */
export const ROLES = Object.freeze({
  LEARNER: 'learner',
  SALES_MANAGER: 'sales_manager',
  PRODUCT_MANAGER: 'product_manager',
  COMPANY_ADMIN: 'company_admin',
  SUPER_ADMIN: 'super_admin',
});

export const ROLE_LABELS = Object.freeze({
  learner: 'Learner',
  sales_manager: 'Sales Manager',
  product_manager: 'Product Manager',
  company_admin: 'Company Admin',
  super_admin: 'Super Admin',
});

/** Tag colours per role (Ant Design preset colours, as used elsewhere). */
export const ROLE_COLORS = Object.freeze({
  learner: 'default',
  sales_manager: 'blue',
  product_manager: 'cyan',
  company_admin: 'purple',
  super_admin: 'magenta',
});

/** Open the Admin area: content admins (product managers see their assigned products only). */
export const ADMIN_ROLES = [ROLES.PRODUCT_MANAGER, ROLES.COMPANY_ADMIN, ROLES.SUPER_ADMIN];
/** Users, teams and sign-up approvals. */
export const ORG_ADMIN_ROLES = [ROLES.COMPANY_ADMIN, ROLES.SUPER_ADMIN];
/** Manager view (team readiness). */
export const REVIEW_ROLES = [ROLES.SALES_MANAGER, ROLES.PRODUCT_MANAGER, ROLES.COMPANY_ADMIN, ROLES.SUPER_ADMIN];

export const roleLabel = (role) => ROLE_LABELS[role] || String(role || '').replace(/_/g, ' ');

/** Where each role lands after login. */
export function homePathFor(role) {
  if (ADMIN_ROLES.includes(role)) return '/admin';
  if (role === ROLES.SALES_MANAGER) return '/manager';
  return '/learn';
}
