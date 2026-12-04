/**
 * Course outline (Road-Map doc 09 step 2.1): one Tier 3 call proposes the
 * modules, lessons and concepts from a compact page inventory, the segment
 * summaries and the objection library. The result is stored as draft modules
 * with "planned" lessons; a SuperAdmin approves the outline before any lesson
 * is written.
 */
import prisma from '../../config/database.js';
import { callAI } from '../../ai/gateway.js';
import { loadPrompt, renderPrompt } from '../../ai/prompts/index.js';
import { courseOutlineSchema } from '../../ai/schemas/courseOutline.js';
import AppError from '../../utils/AppError.js';
import { segmentTag } from '../segments/segmentRegistry.js';
import { loadProductData } from '../products/productData.js';

const PROMPT = { name: 'course_outline', version: 1 };
const MAX_HEADINGS = 14;

const slug = (s) => s.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');

/** Short heading-like lines of a page: what the page covers, without its body text. */
export function pageHeadings(text, max = MAX_HEADINGS) {
  const seen = new Set();
  const out = [];
  for (const raw of text.split('\n')) {
    const line = raw.trim();
    if (line.length < 4 || line.length > 90) continue;
    if (/[.?!:,;]$/.test(line) || /^(\*|\d+\.?|\[Screen)/.test(line)) continue;
    const key = line.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(line);
    if (out.length >= max) break;
  }
  return out;
}

/** True when a page may feed the course (not excluded, and comparisons only for top competitors). */
export function isCoursePage(url, { excludePaths = [], comparisonPath = null, topCompetitors = [] }) {
  const { pathname } = new URL(url);
  if (excludePaths.some((p) => pathname.startsWith(p))) return false;
  if (comparisonPath && pathname.startsWith(comparisonPath) && pathname !== comparisonPath) {
    return topCompetitors.some((c) => pathname.includes(slug(c)));
  }
  return true;
}

/** Pages a course for this product may use, with title and headings. */
export async function buildPageInventory(productId, settings) {
  const sources = await prisma.kb_sources.findMany({
    where: { product_id: productId, status: 'active', text: { not: null } },
    select: { url: true, title: true, text: true },
    orderBy: { url: 'asc' },
  });
  return sources
    .filter((s) => isCoursePage(s.url, settings))
    .map((s, i) => ({ id: `P${String(i + 1).padStart(3, '0')}`, url: s.url, title: s.title || '', headings: pageHeadings(s.text) }));
}

/**
 * Cleans the model's outline: maps page IDs to URLs (unknown IDs removed), keeps
 * only known segment tags, assigns concept IDs ("M03-C2"), and lists warnings.
 * @param {{ pages: { id: string, url: string }[], allowedTags: string[] }} p
 */
export function normalizeOutline(outline, { pages, allowedTags }) {
  const urlById = new Map(pages.map((p) => [p.id, p.url]));
  const tags = new Set(allowedTags);
  const warnings = [];

  const modules = outline.modules.map((m, i) => {
    const n = String(i + 1).padStart(2, '0');
    const lessons = m.lessons.map((l) => {
      const ids = l.source_pages.map((p) => p.trim().toUpperCase());
      const kept = [...new Set(ids.filter((id) => urlById.has(id)).map((id) => urlById.get(id)))];
      const removed = ids.filter((id) => !urlById.has(id));
      if (removed.length) warnings.push(`M${n} "${l.title}": removed page IDs not in the inventory: ${removed.join(', ')}`);
      const categories = [...new Set(l.objection_categories)];
      if (!kept.length && !categories.length) warnings.push(`M${n} "${l.title}": no source pages or objection categories`);
      else if (!kept.length && m.kind !== 'skills') warnings.push(`M${n} "${l.title}": no source pages`);
      return { title: l.title.trim(), focus: l.focus.trim(), source_urls: kept, objection_categories: categories };
    });
    return {
      title: m.title.trim(),
      kind: m.kind,
      summary: m.summary.trim(),
      objectives: m.objectives,
      concepts: m.concepts.map((c, k) => ({ id: `M${n}-C${k + 1}`, name: c.name.trim(), description: c.description.trim() })),
      segment_tags: [...new Set(m.segment_tags.filter((t) => tags.has(t)))],
      source_urls: [...new Set(lessons.flatMap((l) => l.source_urls))],
      lessons,
    };
  });
  return { modules, warnings };
}

async function programContext(programId) {
  const program = await prisma.programs.findUniqueOrThrow({
    where: { id: programId },
    include: { product: true, rubric_dimensions: { orderBy: { sort_order: 'asc' } } },
  });
  const course = loadProductData(program.product.slug, 'course', {});
  const facts = loadProductData(program.product.slug, 'product', {});
  return {
    program,
    product: program.product,
    settings: {
      excludePaths: course.exclude_paths || [],
      comparisonPath: course.comparison_path || null,
      topCompetitors: facts.top_competitors || [],
      targetModules: course.target_modules || '10 to 15',
      lessonsPerModule: course.lessons_per_module || '3 to 5',
      suggestedOutline: course.suggested_outline || [],
    },
  };
}

/**
 * Proposes the outline and stores it as draft modules with planned lessons.
 * Refuses when any module of the program is past draft: edit those by hand instead.
 */
export async function generateCourseOutline({ programId, userId = null }) {
  const { program, product, settings } = await programContext(programId);

  const advanced = await prisma.modules.count({ where: { program_id: programId, status: { not: 'draft' } } });
  if (advanced) {
    throw new AppError('Some modules are already approved or published, so the outline cannot be regenerated. Edit the modules instead.', 409);
  }

  const inventory = await buildPageInventory(product.id, settings);
  const segments = await prisma.product_segments.findMany({
    where: { product_id: product.id, status: { not: 'rejected' } },
    orderBy: [{ dimension: 'asc' }, { name: 'asc' }],
  });
  const objectionCounts = await prisma.objections.groupBy({
    by: ['category'],
    where: { product_id: product.id, status: { not: 'rejected' } },
    _count: { _all: true },
  });
  const allowedTags = segments.map((s) => segmentTag(s.dimension, s.name));

  const prompt = loadPrompt(PROMPT.name, PROMPT.version);
  const system = renderPrompt(prompt.text, {
    program_name: program.name,
    product_name: product.name,
    rubric_dimensions: program.rubric_dimensions.map((d) => d.name).join(', '),
    target_modules: settings.targetModules,
    lessons_per_module: settings.lessonsPerModule,
    top_competitors: settings.topCompetitors.join(', ') || 'none',
    segment_tags: allowedTags.join(', '),
  });
  const content = [
    '<page_inventory>',
    ...inventory.map((p) => `- ${p.id} | ${p.url} | ${p.title} | ${p.headings.join('; ')}`),
    '</page_inventory>',
    '<segments>',
    ...segments.map((s) => `- ${segmentTag(s.dimension, s.name)}: ${s.profile?.summary || s.name}`),
    '</segments>',
    '<objection_library>',
    ...objectionCounts.map((c) => `- ${c.category}: ${c._count._all} items`),
    '</objection_library>',
    '<suggested_outline>',
    ...settings.suggestedOutline.map((m, i) => `${i + 1}. ${m}`),
    '</suggested_outline>',
  ].join('\n');

  const { data, model, costUsd, cached } = await callAI({
    route: 'course_outline',
    system,
    messages: [{ role: 'user', content }],
    schema: courseOutlineSchema,
    schemaName: 'course_outline',
    promptVersion: prompt.version,
    userId,
  });

  const { modules, warnings } = normalizeOutline(data, { pages: inventory, allowedTags });

  await prisma.$transaction(async (tx) => {
    await tx.modules.deleteMany({ where: { program_id: programId, status: 'draft' } });
    for (const [i, m] of modules.entries()) {
      await tx.modules.create({
        data: {
          organization_id: program.organization_id,
          program_id: programId,
          sort_order: i + 1,
          title: m.title,
          kind: m.kind,
          outline: {
            summary: m.summary,
            objectives: m.objectives,
            concepts: m.concepts,
            source_urls: m.source_urls,
            segment_tags: m.segment_tags,
            warnings: warnings.filter((w) => w.startsWith(`M${String(i + 1).padStart(2, '0')} `)),
          },
          status: 'draft',
          prompt_version: prompt.version,
          model,
          lessons: {
            create: m.lessons.map((l, k) => ({
              sort_order: k + 1,
              title: l.title,
              focus: l.focus,
              plan: { source_urls: l.source_urls, objection_categories: l.objection_categories },
              status: 'planned',
            })),
          },
        },
      });
    }
  }, { timeout: 60_000, maxWait: 10_000 }); // ~70 inserts against a remote database

  return {
    modules: modules.length,
    lessons: modules.reduce((n, m) => n + m.lessons.length, 0),
    inventoryPages: inventory.length,
    warnings,
    costUsd,
    cached,
  };
}
