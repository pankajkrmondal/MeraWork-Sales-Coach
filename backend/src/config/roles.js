/**
 * Roles (G1, doc 13 section 6.6; GAP_MAP section 2). Five ranked roles:
 *   super_admin (5)     platform owners (Pankaj, Harish, Rohit, Sachin): every module,
 *                       companies, the sign-up switch, AI cost
 *   company_admin (4)   one company: users, teams, product assignments, all its
 *                       products' content, manager view of everyone
 *   product_manager (3) content review, course, personas, website updates and
 *                       certificates of the products assigned to them only
 *   sales_manager (2)   manager view of the teams they manage; learns like a learner
 *   learner (1)         the courses they are enrolled in
 * A user may manage only users of a lower rank (super admins may also manage other
 * super admins of their own organisation). See services/users/policy.js.
 */
export const ROLES = Object.freeze({
  LEARNER: 'learner',
  SALES_MANAGER: 'sales_manager',
  PRODUCT_MANAGER: 'product_manager',
  COMPANY_ADMIN: 'company_admin',
  SUPER_ADMIN: 'super_admin',
});

export const ROLE_RANK = Object.freeze({
  learner: 1,
  sales_manager: 2,
  product_manager: 3,
  company_admin: 4,
  super_admin: 5,
});

export const ROLE_LABELS = Object.freeze({
  learner: 'Learner',
  sales_manager: 'Sales Manager',
  product_manager: 'Product Manager',
  company_admin: 'Company Admin',
  super_admin: 'Super Admin',
});

export const ALL_ROLES = Object.freeze(Object.values(ROLES));

/** Roles stored before G1, mapped to their G1 role. */
export const LEGACY_ROLES = Object.freeze({ product_admin: ROLES.PRODUCT_MANAGER });

export function normalizeRole(role) {
  return LEGACY_ROLES[role] || role;
}

/** Content admins: preview the course and roleplays, review AI content (product managers: assigned products only). */
export const ADMIN_ROLES = [ROLES.PRODUCT_MANAGER, ROLES.COMPANY_ADMIN, ROLES.SUPER_ADMIN];

/** Whole-organisation admins: every product of their organisation, users and teams. */
export const ORG_ADMIN_ROLES = [ROLES.COMPANY_ADMIN, ROLES.SUPER_ADMIN];

/** May read other people's roleplay transcripts, scorecards and readiness (within their scope). */
export const REVIEW_ROLES = [ROLES.SALES_MANAGER, ROLES.PRODUCT_MANAGER, ROLES.COMPANY_ADMIN, ROLES.SUPER_ADMIN];

/** Team roles: a team's managers must be sales managers; members are learners or sales managers. */
export const TEAM_MEMBER_ROLES = [ROLES.LEARNER, ROLES.SALES_MANAGER];
export const TEAM_MANAGER_ROLES = [ROLES.SALES_MANAGER];

export const USER_STATUS = Object.freeze({
  PENDING: 'pending',
  ACTIVE: 'active',
  DISABLED: 'disabled',
});
