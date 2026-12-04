import { z } from 'zod';

/** sync_classify (Tier 1): what kind of website change this is (doc 11 section 5). */
export const SYNC_CHANGE_TYPES = Object.freeze(['new_feature', 'changed_fact', 'wording']);

export const syncClassifySchema = z.object({
  change_type: z.enum(SYNC_CHANGE_TYPES).describe('new_feature: a capability the course does not cover yet; changed_fact: a fact a salesperson relies on changed (price, limit, platform, integration, process, claim); wording: style or layout only'),
  summary: z.string().describe('One sentence for the reviewer: what changed'),
  changed_facts: z.array(z.string()).describe('Each fact that changed, as "before → after" when both are known; empty for wording'),
  feature_name: z.string().describe('Name of the new feature for new_feature, otherwise empty'),
});

/** sync_new_chapter (Tier 3): a draft lesson for a new feature, for SuperAdmin review. */
export const syncChapterSchema = z.object({
  title: z.string(),
  suggested_module: z.number().int().describe('Number of the course module this lesson fits best'),
  content_md: z.string().describe('The lesson in Markdown, 300 to 600 words'),
  key_points: z.array(z.string()).describe('3 to 5 key points'),
});
