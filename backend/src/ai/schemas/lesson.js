import { z } from 'zod';

/** Output contract for the lesson_write route (doc 09 step 2.3). */
export const lessonSchema = z.object({
  content_md: z.string().describe('The lesson in Markdown with ## section headings'),
  key_points: z.array(z.string()).describe('Three to six one-line facts to remember'),
  source_urls: z.array(z.string()).describe('Pages the lesson relies on, copied from the source tags'),
});
