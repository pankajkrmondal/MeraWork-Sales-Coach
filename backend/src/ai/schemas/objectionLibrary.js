import { z } from 'zod';

export const OBJECTION_CATEGORIES = Object.freeze([
  'price',
  'privacy_trust',
  'competitor',
  'adoption',
  'value_roi',
  'fit_scope',
  'setup_support',
  'other',
]);

/** Output contract for the objection_library route (doc 09 step 1.10). */
export const objectionLibrarySchema = z.object({
  items: z.array(
    z.object({
      category: z.enum(OBJECTION_CATEGORIES),
      objection: z.string().describe("The buyer's words"),
      response: z.string().describe('One to three sentences, supported by the sources'),
      proof_point: z.string().describe('Supporting result or story from the sources, or empty string'),
      competitor: z.string().describe('Competitor name for competitor objections, or empty string'),
      segment_tags: z.array(z.string()),
      source_urls: z.array(z.string()),
    }),
  ),
});
