/**
 * Builds a segment profile from one solution page (Road-Map doc 09 step 1.10,
 * doc 11 section 4). This is also the reference example of how a service calls
 * the AI: load a versioned prompt, call the gateway with a route and a zod
 * schema, store the output as a draft with its prompt version.
 */
import prisma from '../../config/database.js';
import { callAI } from '../../ai/gateway.js';
import { loadPrompt, renderPrompt } from '../../ai/prompts/index.js';
import { segmentProfileSchema } from '../../ai/schemas/segmentProfile.js';
import { sha256 } from '../../utils/hash.js';

/**
 * @param {object} p
 * @param {string} p.sourceId   kb_sources row of the solution page
 * @param {'need'|'team'|'industry'|'role'|'size'|'custom'} p.dimension
 * @param {string} p.segmentName e.g. "IT and Software"
 * @param {string} [p.userId]    who triggered it (for the usage log)
 * @param {boolean} [p.force]    regenerate even an approved profile whose page has not changed
 * @returns {Promise<{ segment: object, skipped: boolean, costUsd: number, cached: boolean }>}
 */
export async function buildSegmentProfile({ sourceId, dimension, segmentName, userId = null, force = false }) {
  const source = await prisma.kb_sources.findUniqueOrThrow({ where: { id: sourceId } });
  const product = await prisma.products.findUniqueOrThrow({ where: { id: source.product_id } });

  // An approved profile of an unchanged page stays as it is: regenerating would reset its approval
  const current = await prisma.product_segments.findUnique({
    where: { product_id_dimension_name: { product_id: product.id, dimension, name: segmentName } },
  });
  if (!force && current?.status === 'approved' && current.content_hash === sha256(source.text)) {
    return { segment: current, skipped: true, costUsd: 0, cached: false };
  }

  const prompt = loadPrompt('segment_profile', 1);
  const system = renderPrompt(prompt.text, {
    product_name: product.name,
    dimension,
    segment_name: segmentName,
    url: source.url ?? '',
  });

  const { data, model, costUsd, cached } = await callAI({
    route: 'segment_profile',
    system,
    messages: [{ role: 'user', content: `<page_text>\n${source.text}\n</page_text>` }],
    schema: segmentProfileSchema,
    schemaName: 'segment_profile',
    promptVersion: prompt.version,
    userId,
  });

  const segment = await prisma.product_segments.upsert({
    where: { product_id_dimension_name: { product_id: product.id, dimension, name: segmentName } },
    create: {
      organization_id: product.organization_id,
      product_id: product.id,
      dimension,
      name: segmentName,
      source_url: source.url,
      profile: { ...data, _meta: { model, prompt_version: prompt.version } },
      status: 'draft',
      content_hash: sha256(source.text),
    },
    update: {
      profile: { ...data, _meta: { model, prompt_version: prompt.version } },
      status: 'draft', // any regeneration needs approval again
      content_hash: sha256(source.text),
      approved_by: null,
      approved_at: null,
    },
  });
  return { segment, skipped: false, costUsd, cached };
}
