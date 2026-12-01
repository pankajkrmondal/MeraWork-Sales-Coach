/**
 * Roles (Road-Map doc 02 section 1, doc 10 B9).
 * super_admin: reviews and publishes AI content, approves sign-ups, works the
 * daily-sync queue. Held by Pankaj, Harish, Rohit and Sachin.
 */
export const ROLES = Object.freeze({
  LEARNER: 'learner',
  SALES_MANAGER: 'sales_manager',
  PRODUCT_ADMIN: 'product_admin',
  SUPER_ADMIN: 'super_admin',
});

export const ADMIN_ROLES = [ROLES.PRODUCT_ADMIN, ROLES.SUPER_ADMIN];

export const USER_STATUS = Object.freeze({
  PENDING: 'pending',
  ACTIVE: 'active',
  DISABLED: 'disabled',
});
