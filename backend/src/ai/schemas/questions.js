import { z } from 'zod';

export const QUESTION_TYPES = Object.freeze(['mcq', 'scenario_mcq', 'true_false']);
export const DIFFICULTIES = Object.freeze(['easy', 'medium', 'hard']);

/** Output contract for the question_pool route (doc 08 section 3, doc 09 step 4.1). */
export const questionWriteSchema = z.object({
  questions: z.array(
    z.object({
      concept_id: z.string().describe('One of the module concept IDs, e.g. "M03-C2"'),
      type: z.enum(QUESTION_TYPES),
      difficulty: z.enum(DIFFICULTIES),
      stem: z.string(),
      options: z.array(z.string()).describe('Four options for mcq and scenario_mcq; ["True", "False"] for true_false'),
      correct_option_text: z.string().describe('Exactly one of the options, copied character for character'),
      explanation: z.string().describe('Why the answer is right, in one or two sentences, from the lesson'),
      segment_tags: z.array(z.string()),
    }),
  ),
});

/** Output contract for the question_verify route (doc 09 step 4.2): one verdict per question. */
export const questionVerifySchema = z.object({
  verdicts: z.array(
    z.object({
      index: z.number().int().describe('The question number as given'),
      answer_supported: z.boolean().describe('The keyed answer is fully supported by the lesson'),
      single_correct: z.boolean().describe('No other option could reasonably be argued as correct'),
      issue: z.string().describe('Short reason when either check fails, otherwise empty'),
    }),
  ),
});
