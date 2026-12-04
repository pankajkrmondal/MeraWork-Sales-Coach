import { z } from 'zod';

/**
 * Output contract for the score_practice and score_certification routes (doc 08
 * section 3, "Roleplay evaluation"). The model returns per-dimension scores
 * only; the overall percentage is computed in code (services/scoring/readiness.js).
 * Counts, known keys and evidence quotes are checked in code
 * (services/scoring/evaluation.service.js), because strict structured outputs
 * do not support length limits.
 */
export const OBJECTION_STATUSES = Object.freeze(['handled', 'partly', 'missed', 'not_raised']);

export const evaluationSchema = z.object({
  dimensions: z.array(
    z.object({
      key: z.string().describe('Dimension key from the rubric, e.g. "objection_handling"'),
      score: z.number().int().describe('0 to 100, using the anchors'),
      evidence_quote: z.string().describe('Exact words copied from one salesperson message; empty if the skill was not shown'),
      reason: z.string().describe('One or two sentences: why this score, naming the moment in the call'),
    }),
  ),
  objections: z.array(
    z.object({
      objection_id: z.string().describe('Reference of the buyer\'s hidden objection, e.g. "O3"'),
      status: z.enum(OBJECTION_STATUSES),
      note: z.string().describe('One sentence on how the salesperson dealt with it'),
    }),
  ),
  factual_errors: z.array(
    z.object({
      claim: z.string().describe('What the salesperson said'),
      correct_fact: z.string().describe('The correct fact from the fact sheet'),
    }),
  ),
  strengths: z.array(z.string()).describe('2 to 4 specific things done well'),
  improvements: z.array(z.string()).describe('2 to 4 specific, actionable gaps, each naming what to do next time'),
  recommended_modules: z.array(z.string()).describe('1 to 3 module references from the course list, e.g. "M9", for the weakest skills'),
  summary: z.string().describe('Two sentences of overall coaching feedback addressed to the salesperson as "you"'),
});
