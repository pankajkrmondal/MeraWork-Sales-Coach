import { z } from 'zod';
import { OBJECTION_CATEGORIES } from './objectionLibrary.js';

export const MODULE_KINDS = Object.freeze(['product', 'segment', 'skills']);

/**
 * Output contract for the course_outline route (doc 09 step 2.1). Concept IDs are
 * assigned in code. Pages are cited by short inventory IDs ("P012") rather than
 * URLs, which keeps a 14-module outline well inside the output limit.
 */
export const courseOutlineSchema = z.object({
  modules: z.array(
    z.object({
      title: z.string(),
      kind: z.enum(MODULE_KINDS),
      summary: z.string().describe('Two sentences: what the learner will be able to do after this module'),
      objectives: z.array(z.string()),
      concepts: z.array(
        z.object({
          name: z.string(),
          description: z.string().describe('One sentence; quiz questions are written per concept'),
        }),
      ),
      lessons: z.array(
        z.object({
          title: z.string(),
          focus: z.string().describe('What this lesson must cover, one or two sentences'),
          source_pages: z.array(z.string()).describe('IDs of inventory pages this lesson is written from, e.g. "P012"'),
          objection_categories: z.array(z.enum(OBJECTION_CATEGORIES)).describe('Objection library categories to draw on, if any'),
        }),
      ),
      segment_tags: z.array(z.string()),
    }),
  ),
});
