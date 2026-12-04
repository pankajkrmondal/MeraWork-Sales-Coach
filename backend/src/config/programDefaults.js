/**
 * Defaults for a new coaching program (G2): the six readiness dimensions with their
 * anchors, and the program settings decided for MeraWork on 1 Dec 2026 (doc 10).
 * Used by the seed and by Admin → Products → New product.
 */
// Anchors (doc 08 section 4, evaluator outline): what 20 / 50 / 80 / 100 look
// like in a text roleplay. Stored in rubric_dimensions.anchors; written only
// when a dimension has none yet, so a SuperAdmin's later edits are kept.
export const RUBRIC = [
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

/** Program settings for a new sales program; the certificate title uses the product name. */
export function defaultProgramSettings(productName) {
  return {
    pass_mark: 80, // per module (doc 10 B10)
    overall_pass_mark: 80,
    strict_order: true,
    all_modules_mandatory: true,
    cert_required_personas: 1, // 1 for the pilot, 2 for full rollout (B12)
    certificate_title: `Certified ${productName} Sales Professional`, // B15
    hinglish_accepted: true, // B13
  };
}