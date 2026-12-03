/**
 * Creates one SuperAdmin account, or promotes an existing user to SuperAdmin.
 * Same shape as the seed's SuperAdmin accounts: active, email verified, source "admin".
 * The account joins the organization of an existing SuperAdmin (or the only organization).
 *
 * Run: npm run user:superadmin -- <email> <password> [name]
 * An existing user's password is changed only when --reset-password is given.
 */
import bcrypt from 'bcryptjs';
import prisma, { disconnectDatabase } from '../src/config/database.js';
import { ROLES, USER_STATUS } from '../src/config/roles.js';

async function main() {
  const args = process.argv.slice(2);
  const resetPassword = args.includes('--reset-password');
  const [emailArg, password, ...nameParts] = args.filter((a) => a !== '--reset-password');
  if (!emailArg || !password) {
    throw new Error('Usage: npm run user:superadmin -- <email> <password> [name] [--reset-password]');
  }
  const email = emailArg.trim().toLowerCase();
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) throw new Error(`Not an email address: ${emailArg}`);
  if (password.length < 8) throw new Error('Password must be at least 8 characters.');
  const name = nameParts.join(' ').trim() || email.split('@')[0];

  const existing = await prisma.users.findUnique({ where: { email } });
  if (existing) {
    const data = { role: ROLES.SUPER_ADMIN, status: USER_STATUS.ACTIVE, email_verified_at: existing.email_verified_at ?? new Date() };
    if (resetPassword) data.password_hash = await bcrypt.hash(password, 12);
    await prisma.users.update({ where: { id: existing.id }, data });
    console.log(`Updated ${email}: role super_admin, status active${resetPassword ? ', password reset' : ' (password unchanged)'}.`);
    return;
  }

  const admin = await prisma.users.findFirst({ where: { role: ROLES.SUPER_ADMIN }, select: { organization_id: true } });
  let organizationId = admin?.organization_id;
  if (!organizationId) {
    const orgs = await prisma.organizations.findMany({ select: { id: true }, take: 2 });
    if (orgs.length !== 1) throw new Error('No SuperAdmin to copy the organization from, and not exactly one organization. Run npm run db:seed first.');
    organizationId = orgs[0].id;
  }

  await prisma.users.create({
    data: {
      organization_id: organizationId,
      email,
      name,
      password_hash: await bcrypt.hash(password, 12),
      role: ROLES.SUPER_ADMIN,
      status: USER_STATUS.ACTIVE,
      source: 'admin',
      email_verified_at: new Date(),
    },
  });
  console.log(`Created SuperAdmin ${email} (${name}).`);
}

main()
  .catch((err) => {
    console.error(err.message ?? err);
    process.exitCode = 1;
  })
  .finally(() => disconnectDatabase());
