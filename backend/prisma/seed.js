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

// Anchors (doc 08 section 4, evaluator outline): what 20 / 50 / 80 / 100 look
// like in a text roleplay. Stored in rubric_dimensions.anchors; written only
// when a dimension has none yet, so a SuperAdmin's later edits are kept.
const RUBRIC = [
  {
    key: 'product_knowledge',
    name: 'Product Knowledge',
    anchors: {
      what: 'Accurate, relevant product facts: features, how they work, platforms, security, pricing. No invented features, prices or discounts.',
      20: 'Vague or wrong about the product; invents features or prices, or cannot answer basic questions.',
      50: 'Mostly correct but generic; misses details the buyer asked for or makes a minor error.',
      80: 'Accurate and specific on what the buyer asked; says so honestly when unsure and offers to confirm.',
      100: 'Precise, correct facts chosen for this buyer, including limits and how features work in their setup.',
    },
  },
  {
    key: 'customer_understanding',
    name: 'Customer Understanding',
    anchors: {
      what: 'Discovery: questions about the buyer\'s situation, current process, pains, numbers, impact and who decides; listening and summarising.',
      20: 'Asks no real discovery questions; pitches without knowing the buyer.',
      50: 'Asks a few generic questions; learns part of the situation but not the impact or the decision process.',
      80: 'Asks specific, open questions that uncover the main pains, numbers and goals; reflects them back.',
      100: 'Uncovers pains, impact, current tools, success measures and decision makers, and confirms understanding before pitching.',
    },
  },
  {
    key: 'sales_pitching',
    name: 'Sales Pitching',
    anchors: {
      what: 'Presenting value: linking features to the buyer\'s own problems, benefits and business outcomes, proof points.',
      20: 'Lists features with no link to the buyer; generic claims.',
      50: 'Some features are linked to the buyer\'s needs, but the pitch is mostly generic and lacks proof.',
      80: 'Ties the most relevant features to the buyer\'s stated problems in their words, with a benefit or proof point.',
      100: 'A focused, tailored case: the right few features, clear business value or ROI, and proof that fits this buyer.',
    },
  },
  {
    key: 'objection_handling',
    name: 'Objection Handling',
    anchors: {
      what: 'Handling the buyer\'s concerns: acknowledge, clarify, answer with facts or proof, and check the concern is resolved.',
      20: 'Dismisses, argues with or ignores objections, or answers with something untrue.',
      50: 'Answers objections partly or vaguely; does not check whether the buyer is satisfied.',
      80: 'Acknowledges each objection, answers it with accurate facts or proof, and checks it is resolved.',
      100: 'Uncovers the concern behind the objection, resolves it convincingly with fitting proof, and turns it into progress.',
    },
  },
  {
    key: 'communication',
    name: 'Communication Skills',
    anchors: {
      what: 'Clarity, brevity, professional and friendly tone, answering the question asked, listening. Hinglish is fine and never penalised.',
      20: 'Unclear, rambling, pushy or rude; ignores the buyer\'s questions.',
      50: 'Understandable but long-winded or repetitive; sometimes does not answer the question asked.',
      80: 'Clear, concise and courteous; answers what was asked and adapts to the buyer.',
      100: 'Consistently crisp, warm and well structured; the buyer never has to repeat a question.',
    },
  },
  {
    key: 'closing',
    name: 'Closing Skills',
    anchors: {
      what: 'Moving to a concrete next step at the right time: summarising, proposing a specific step (trial, demo, proposal), agreeing who and when.',
      20: 'No attempt to agree a next step, or pushes for a sale before any discovery.',
      50: 'Proposes a vague or premature next step, or gives up when the buyer hesitates.',
      80: 'Summarises value and proposes a concrete next step with a date or owners once the buyer is ready.',
      100: 'Wins a clear commitment: a specific next step, the people involved, timing and success criteria agreed.',
    },
  },
];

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

  console.log(`Seeded: organization "${org.name}", product "${product.name}", program "${program.name}", ` +
    `${RUBRIC.length} rubric dimensions, ${adminEmails.length} SuperAdmin account(s).`);
}

main()
  .catch((err) => {
    console.error(err);
    process.exitCode = 1;
  })
  .finally(() => disconnectDatabase());
