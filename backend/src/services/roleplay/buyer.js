/**
 * Roleplay engine core (doc 09 step 5.2, doc 08 section 4): the AI buyer.
 *
 *  - The system prompt is the stable prefix: rules, persona card, objections and
 *    product facts. It is identical on every turn of a session, so provider prompt
 *    caching can apply (route flag promptCache).
 *  - The buyer ends each reply with a state line "[[stage=…; outcome=…]]". It is
 *    held back from the stream, so the learner never sees it, and parsed for stage
 *    tracking and for ending the call.
 *  - Practice runs on Tier 1 (roleplay_practice), certification on Tier 2
 *    (roleplay_certification).
 *
 * Used by roleplay.service.js (learners) and scripts/roleplay-sim.mjs (evals).
 */
import { streamAI } from '../../ai/gateway.js';
import { InvalidOutputError } from '../../ai/errors.js';
import { loadPrompt, renderPrompt } from '../../ai/prompts/index.js';

// v2 (2 Dec): state line first (v1 put it last and it was missing on ~1 in 3
// turns), clearer next_step rule, shorter replies
const PROMPT = { name: 'roleplay_buyer', version: 2 };
export const STAGES = Object.freeze(['discovery', 'pitch', 'objections', 'close']);
export const OUTCOMES = Object.freeze(['open', 'next_step', 'ended']);
const MARKER = '[[';

const LAST_TURN_NOTE = `

# Time

The meeting time is up. In this reply, wrap up naturally: agree to a concrete next step if your conditions are met, otherwise say politely that you have to go. Set OUTCOME to next_step or ended.`;

/**
 * Passes streamed text through to onText without the state line:
 *  - a state line at the very start ("[[…]]", prompt v2) is held back and dropped
 *  - from a later "[[" onward everything is held back (prompt v1 put it last)
 * A possible partial marker at the end of a chunk is kept until the next chunk decides it.
 */
export function createMarkerFilter(onText, marker = MARKER) {
  let pending = '';
  let stopped = false;
  let atStart = true;
  let trimLead = false; // after a leading state line, drop whitespace up to the first visible character
  return {
    push(chunk) {
      if (stopped || !chunk) return;
      pending += chunk;
      if (atStart) {
        const lead = pending.trimStart();
        if (lead.length < marker.length && marker.startsWith(lead)) return; // too early to tell
        if (lead.startsWith(marker)) {
          const close = lead.indexOf(']]');
          if (close < 0) return; // wait for the end of the state line
          pending = lead.slice(close + 2);
          trimLead = true;
        }
        atStart = false;
      }
      if (trimLead) {
        pending = pending.replace(/^\s+/, '');
        if (!pending) return;
        trimLead = false;
      }
      const at = pending.indexOf(marker);
      if (at >= 0) {
        const out = pending.slice(0, at);
        if (out) onText(out);
        pending = '';
        stopped = true;
        return;
      }
      let keep = 0;
      for (let k = Math.min(marker.length - 1, pending.length); k > 0; k -= 1) {
        if (marker.startsWith(pending.slice(-k))) {
          keep = k;
          break;
        }
      }
      const out = pending.slice(0, pending.length - keep);
      if (out) onText(out);
      pending = pending.slice(pending.length - keep);
    },
    /** End of stream without a marker: release what was held back (never an unfinished state line). */
    flush() {
      if (!stopped && pending && !(atStart && pending.trimStart().startsWith(marker))) onText(pending);
      pending = '';
    },
  };
}

/** Splits a full buyer reply into the visible text and its state line (at the start or the end). */
export function parseBuyerReply(text) {
  let body = text;
  let state = '';
  const lead = body.match(/^\s*\[\[([^\]]*)\]\]\s*/);
  if (lead) {
    state = lead[1];
    body = body.slice(lead[0].length);
  }
  const at = body.indexOf(MARKER);
  if (at >= 0) {
    if (!state) state = body.slice(at);
    body = body.slice(0, at);
  }
  const reply = body.trim();
  const stage = state.match(/stage\s*=\s*([a-z_]+)/i)?.[1]?.toLowerCase();
  const outcome = state.match(/outcome\s*=\s*([a-z_]+)/i)?.[1]?.toLowerCase();
  return {
    reply,
    stage: STAGES.includes(stage) ? stage : null,
    outcome: OUTCOMES.includes(outcome) ? outcome : 'open',
    hasState: Boolean(state),
  };
}

const bullets = (items) => (items || []).map((x) => `- ${x}`).join('\n');

/** The persona card as prompt text. Hidden objections go in their own section. */
export function personaBlock(card) {
  const c = card.company || {};
  return [
    `You are ${card.name}, ${card.title} at ${c.name}, a ${c.industry} company with ${c.employees} employees. Team setup: ${c.team_setup}.`,
    c.about && `About the company: ${c.about}`,
    `Situation: ${card.situation}`,
    `How you work today: ${card.current_tools}`,
    `Your pains:\n${bullets(card.pains)}`,
    `Your goals:\n${bullets(card.goals)}`,
    `How you measure success:\n${bullets(card.success_measures)}`,
    `Budget and buying process: ${card.budget_and_process}`,
    `Personality: ${card.personality}`,
    `Facts you share only when a good question earns them:\n${bullets(card.company_facts)}`,
    `How the call came about (the salesperson knows this): ${card.scenario_brief}`,
  ].filter(Boolean).join('\n\n');
}

/** Each objection keeps its reference (e.g. [O11]), since the next-step conditions may cite it. */
export function objectionsBlock(card) {
  return (card.hidden_objections || [])
    .map((o, i) => [
      `${i + 1}. [${o.objection_id}] You say something like: "${o.raise_as}"`,
      `   When: ${o.when}`,
      `   Satisfied when: ${o.satisfied_when}`,
      o.library?.response && `   A complete answer would cover: ${o.library.response}`,
    ].filter(Boolean).join('\n'))
    .join('\n');
}

/**
 * Builds the stable system prompt of a session.
 * @param {object} p
 * @param {{ counterpart?: string }} p.program
 * @param {{ name: string }} p.product
 * @param {{ card: object }} p.persona
 * @param {{ pricing_rule?: string, top_competitors?: string[], buyer_summary?: string }} p.facts
 */
export function buyerSystemPrompt({ program, product, persona, facts = {} }) {
  const prompt = loadPrompt(PROMPT.name, PROMPT.version);
  const system = renderPrompt(prompt.text, {
    counterpart: program.counterpart || 'buyer',
    product_name: product.name,
    persona_block: personaBlock(persona.card),
    objections_block: objectionsBlock(persona.card),
    product_summary: facts.buyer_summary || `${product.name} is the product the salesperson sells.`,
    pricing_rule: facts.pricing_rule || 'as listed on the website.',
    competitors: (facts.top_competitors || []).join(', ') || 'other tools',
    next_step_conditions: persona.card.next_step_conditions,
  });
  return { system, promptVersion: prompt.version };
}

/** Stored turns → chat messages (the learner is the "user", the buyer the "assistant"). */
export function toMessages(turns) {
  return turns.map((t) => ({ role: t.speaker === 'learner' ? 'user' : 'assistant', content: t.content }));
}

/**
 * One buyer reply, streamed through onDelta without the state line.
 * @returns {Promise<{ reply, stage, outcome, hasState, model, costUsd }>}
 */
export async function buyerTurn({ mode, system, promptVersion, history, learnerText, isLast = false, userId = null, onDelta, signal }) {
  const route = mode === 'certification' ? 'roleplay_certification' : 'roleplay_practice';
  const filter = createMarkerFilter((t) => onDelta?.(t));
  const result = await streamAI({
    route,
    // The last-turn note goes after the cached prefix's text, so only that one call misses the cache
    system: isLast ? system + LAST_TURN_NOTE : system,
    messages: [...history, { role: 'user', content: learnerText }],
    promptVersion,
    userId,
    onDelta: (t) => filter.push(t),
    signal,
  });
  filter.flush();
  const parsed = parseBuyerReply(result.text);
  if (!parsed.reply) throw new InvalidOutputError('empty buyer reply');
  return { ...parsed, raw: result.text, model: result.model, costUsd: result.costUsd };
}
