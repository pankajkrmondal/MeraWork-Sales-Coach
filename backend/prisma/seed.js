/**
 * Seeds the starting data (safe to run more than once):
 *  - organization, the MeraWork product (https://mera.work)
 *  - the "MeraWork Sales Coach" program with settings decided on 1 Dec 2026 (doc 10)
 *  - the six readiness dimensions from the concept doc, equal weights
 *  - signup_enabled setting
 *  - SuperAdmin accounts from SC_SEED_ADMIN_EMAILS (Pankaj, Harish, Rohit, Sachin)
 * Run: npm run db:seed
 */
import bcrypt from 'bcryptjs';
import prisma, { disconnectDatabase } from '../src/config/database.js';
import config from '../src/config/index.js';
import { ROLES, USER_STATUS } from '../src/config/roles.js';
import { RUBRIC } from '../src/config/programDefaults.js';

async function main() {
  const org = await prisma.organizations.upsert({
    where: { slug: 'internal' },
    create: { name: 'Internal', slug: 'internal' },
    update: {},
  });

  const product = await prisma.products.upsert({
    where: { organization_id_slug: { organization_id: org.id, slug: 'merawork' } },
    create: {
      organization_id: org.id,
      name: 'MeraWork',
      slug: 'merawork',
      website_url: 'https://mera.work',
      sitemap_url: 'https://mera.work/sitemap.xml',
      exclude_paths: [],
      status: 'draft',
    },
    update: {},
  });

  let program = await prisma.programs.findFirst({ where: { product_id: product.id, type: 'sales' } });
  if (!program) {
    program = await prisma.programs.create({
      data: {
        organization_id: org.id,
        product_id: product.id,
        type: 'sales',
        name: 'MeraWork Sales Coach',
        counterpart: 'buyer',
        settings: {
          pass_mark: 80, // per module (doc 10 B10)
          overall_pass_mark: 80,
          strict_order: true,
          all_modules_mandatory: true,
          cert_required_personas: 1, // 1 for the pilot, 2 for full rollout (B12)
          certificate_title: 'Certified MeraWork Sales Professional', // B15
          hinglish_accepted: true, // B13
        },
      },
    });
  }

  for (const [i, d] of RUBRIC.entries()) {
    const row = await prisma.rubric_dimensions.upsert({
      where: { program_id_key: { program_id: program.id, key: d.key } },
      create: { program_id: program.id, key: d.key, name: d.name, weight: 1, sort_order: i, anchors: d.anchors },
      update: {},
    });
    if (!row.anchors || !Object.keys(row.anchors).length) {
      await prisma.rubric_dimensions.update({ where: { id: row.id }, data: { anchors: d.anchors } });
    }
  }

  await prisma.app_settings.upsert({
    where: { key: 'signup_enabled' },
    create: { key: 'signup_enabled', value: config.signup.enabledDefault },
    update: {},
  });

  const { adminEmails, adminPassword } = config.seed;
  if (adminEmails.length && !adminPassword) {
    throw new Error('Set SC_SEED_ADMIN_PASSWORD to create the SuperAdmin accounts.');
  }
  for (const email of adminEmails) {
    const lower = email.toLowerCase();
    await prisma.users.upsert({
      where: { email: lower },
      create: {
        organization_id: org.id,
        email: lower,
        name: lower.split('@')[0],
        password_hash: await bcrypt.hash(adminPassword, 12),
        role: ROLES.SUPER_ADMIN,
        status: USER_STATUS.ACTIVE,
        source: 'admin',
        email_verified_at: new Date(),
      },
      update: {},
    });
  }

  // G1: the old "product_admin" role is now "product_manager" (rerunnable; changes nothing once done)
  const renamed = await prisma.users.updateMany({ where: { role: 'product_admin' }, data: { role: ROLES.PRODUCT_MANAGER } });
  if (renamed.count) console.log(`Renamed ${renamed.count} product_admin user(s) to product_manager.`);

  console.log(`Seeded: organization "${org.name}", product "${product.name}", program "${program.name}", ` +
    `${RUBRIC.length} rubric dimensions, ${adminEmails.length} SuperAdmin account(s).`);
}

main()
  .catch((err) => {
    console.error(err);
    process.exitCode = 1;
  })
  .finally(() => disconnectDatabase());
