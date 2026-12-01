import { z } from 'zod';

/** Output contract for the segment_profile route (doc 11, section 4.1). */
export const segmentProfileSchema = z.object({
  summary: z.string().describe('One or two sentences on who this segment is and what they want'),
  pains: z.array(z.string()),
  goals: z.array(z.string()),
  measures: z.array(z.string()),
  objections: z.array(
    z.object({
      objection: z.string(),
      supported_answer: z.string(),
    }),
  ),
  proof_points: z.array(z.string()),
  faqs: z.array(
    z.object({
      question: z.string(),
      answer: z.string(),
    }),
  ),
});
