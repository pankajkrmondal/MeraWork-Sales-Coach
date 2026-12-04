import { test } from 'node:test';
import assert from 'node:assert/strict';
import { normalizeRole, ROLES } from '../../config/roles.js';
import {
  assignableRoles, canAccessProduct, canManageUser, canReviewLearner, generatePassword, passwordProblem, slugify, userChangeProblem,
} from '../../services/users/policy.js';
import { evaluationView } from '../../services/roleplay/roleplay.service.js';

const ORG = 'org-internal';
const OTHER = 'org-client';
const user = (id, role, org = ORG, extra = {}) => ({ id, role, organization_id: org, status: 'active', ...extra });

const sa = user('sa', ROLES.SUPER_ADMIN);
const ca = user('ca', ROLES.COMPANY_ADMIN);
const pm = user('pm', ROLES.PRODUCT_MANAGER, ORG, { productIds: ['p1'] });
const sm = user('sm', ROLES.SALES_MANAGER);
const learner = user('l1', ROLES.LEARNER);

test('roles: the old product_admin role maps to product_manager', () => {
  assert.equal(normalizeRole('product_admin'), ROLES.PRODUCT_MANAGER);
  assert.equal(normalizeRole('learner'), 'learner');
});

test('roles: each role may give only roles below its own rank', () => {
  assert.deepEqual(assignableRoles(ca), ['product_manager', 'sales_manager', 'learner']);
  assert.deepEqual(assignableRoles(pm), ['sales_manager', 'learner']);
  assert.deepEqual(assignableRoles(sm), ['learner']);
  assert.deepEqual(assignableRoles(learner), []);
});

test('roles: super admins may create super admins only in their own organisation', () => {
  assert.ok(assignableRoles(sa, ORG).includes('super_admin'));
  assert.ok(!assignableRoles(sa, OTHER).includes('super_admin'));
  assert.ok(assignableRoles(sa, OTHER).includes('company_admin'));
});

test('roles: managing users needs a higher rank and the same organisation', () => {
  assert.ok(canManageUser(ca, learner));
  assert.ok(canManageUser(ca, pm));
  assert.ok(!canManageUser(ca, user('ca2', ROLES.COMPANY_ADMIN)), 'same rank');
  assert.ok(!canManageUser(ca, sa), 'higher rank');
  assert.ok(!canManageUser(ca, user('x', ROLES.LEARNER, OTHER)), 'other organisation');
  assert.ok(!canManageUser(pm, learner) === false, 'product managers outrank learners');
  assert.ok(canManageUser(sa, user('y', ROLES.COMPANY_ADMIN, OTHER)), 'super admins manage every company');
  assert.ok(canManageUser(sa, user('sa2', ROLES.SUPER_ADMIN)), 'super admins manage super admins of their organisation');
  assert.ok(!canManageUser(sa, user('sa3', ROLES.SUPER_ADMIN, OTHER)));
});

test('roles: nobody changes their own role or status, and the last super admin stays', () => {
  assert.match(userChangeProblem({ actor: sa, target: sa, next: { role: 'learner' }, activeSuperAdmins: 2 }), /cannot change this user|own role/);
  const sa2 = user('sa2', ROLES.SUPER_ADMIN);
  assert.equal(userChangeProblem({ actor: sa, target: sa2, next: { status: 'disabled' }, activeSuperAdmins: 2 }), null);
  assert.match(userChangeProblem({ actor: sa, target: sa2, next: { role: 'learner' }, activeSuperAdmins: 1 }), /last active Super Admin/);
});

test('roles: a company admin cannot promote anyone to company admin or above', () => {
  assert.match(userChangeProblem({ actor: ca, target: learner, next: { role: 'company_admin' } }), /cannot give this role/);
  assert.equal(userChangeProblem({ actor: ca, target: learner, next: { role: 'sales_manager' } }), null);
  assert.equal(userChangeProblem({ actor: ca, target: learner, next: { status: 'disabled' } }), null);
  assert.match(userChangeProblem({ actor: ca, target: { ...learner, status: 'pending' }, next: { status: 'active' } }), /Sign-ups to approve/);
});

test('roles: product managers reach only their assigned products', () => {
  assert.ok(canAccessProduct(pm, { id: 'p1', organization_id: ORG }));
  assert.ok(!canAccessProduct(pm, { id: 'p2', organization_id: ORG }));
  assert.ok(canAccessProduct(ca, { id: 'p2', organization_id: ORG }));
  assert.ok(!canAccessProduct(ca, { id: 'p3', organization_id: OTHER }));
  assert.ok(!canAccessProduct(sm, { id: 'p1', organization_id: ORG }));
  assert.ok(!canAccessProduct(learner, { id: 'p1', organization_id: ORG }));
});

test('roles: sales managers review only the learners of their teams', () => {
  assert.ok(canReviewLearner(sm, { learnerId: 'l1', productId: 'p1', managedUserIds: ['l1'] }));
  assert.ok(!canReviewLearner(sm, { learnerId: 'l2', productId: 'p1', managedUserIds: ['l1'] }));
  assert.ok(canReviewLearner(pm, { learnerId: 'l2', productId: 'p1' }));
  assert.ok(!canReviewLearner(pm, { learnerId: 'l2', productId: 'p2' }));
  assert.ok(canReviewLearner(ca, { learnerId: 'l2', productId: 'p2' }));
  assert.ok(!canReviewLearner(learner, { learnerId: 'l2', productId: 'p1' }));
  assert.ok(canReviewLearner(learner, { learnerId: 'l1', productId: 'p1' }), 'own work');
});

test('roles: passwords need 8+ characters with letters and a number; generated ones pass', () => {
  assert.match(passwordProblem('short1'), /at least 8/);
  assert.match(passwordProblem('lettersonly'), /number/);
  assert.equal(passwordProblem('abcdefg1'), null);
  for (let i = 0; i < 50; i += 1) {
    const p = generatePassword();
    assert.equal(p.length, 12);
    assert.equal(passwordProblem(p), null);
    assert.doesNotMatch(p, /[0O1lI]/, 'no look-alike characters');
  }
});

test('roles: company slugs are URL-safe', () => {
  assert.equal(slugify('Acme Corp, India!'), 'acme-corp-india');
  assert.equal(slugify('   '), 'company');
});

test('roles: a sales manager\'s own certification scorecard hides the buyer\'s objections', () => {
  const e = { id: 'e', status: 'done', overall: 70, dimension_scores: [], feedback: { objections: [{ objection_id: 'O1' }] }, runs: [] };
  const session = { mode: 'certification', user_id: 'sm', is_preview: false, persona: { program: { settings: {} } } };
  assert.equal(evaluationView(e, { session, user: sm }).feedback.objections, undefined);
  // Their manager-view reading of a team member's call shows them
  const other = { ...session, user_id: 'l1' };
  assert.equal(evaluationView(e, { session: other, user: sm }).feedback.objections.length, 1);
});
