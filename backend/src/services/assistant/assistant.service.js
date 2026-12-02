/**
 * Learning Assistant (doc 09 step 3.2): Tier 1, streamed, grounded in
 *  - the current module's lessons (stable, first in the prompt so caching can apply), and
 *  - the closest published website chunks for this question (hybrid search).
 * First-turn answers are cached by exact input; a thumbs-down removes the cached
 * answer. Daily question limit per learner; failed answers are not stored and
 * do not count.
 */
import crypto from 'node:crypto';
import prisma from '../../config/database.js';
import config from '../../config/index.js';
import { streamAI } from '../../ai/gateway.js';
import { embedTexts } from '../../ai/embeddings.js';
import { loadPrompt, renderPrompt } from '../../ai/prompts/index.js';
import AppError from '../../utils/AppError.js';
import { istPeriodStart } from '../../utils/time.js';
import { hybridSearch } from '../ingestion/kbStore.js';
import { loadProductData } from '../products/productData.js';
import { programView } from '../learner/progress.service.js';

const PROMPT = { name: 'assistant_answer', version: 1 };
const HISTORY_MESSAGES = 6; // the last three exchanges
const PAGE_RESULTS = 4;

/** Answers given to this user today (IST). Only successful answers are stored, so only they count. */
export async function answersToday(userId) {
  return prisma.assistant_messages.count({
    where: { user_id: userId, role: 'assistant', created_at: { gte: istPeriodStart('day') } },
  });
}

/** Builds the numbered module section of the system prompt and its source list. */
async function moduleMaterial(moduleId) {
  if (!moduleId) return { section: 'There is no current module: the learner is asking from the course home page.', sources: [] };
  const module = await prisma.modules.findFirst({
    where: { id: moduleId, status: 'published' },
    include: { lessons: { where: { status: 'approved' }, orderBy: { sort_order: 'asc' } } },
  });
  if (!module) throw new AppError('Module not found.', 404);
  const sources = module.lessons.map((l, i) => ({ n: i + 1, kind: 'lesson', title: l.title, lesson_id: l.id }));
  const body = module.lessons
    .map((l, i) => `[${i + 1}] Lesson "${l.title}"\n${l.content_md}\n\nKey points: ${(l.key_points || []).join(' | ')}`)
    .join('\n\n---\n\n');
  return { section: `Current module ${module.sort_order}: ${module.title}\n\nCourse lessons:\n\n${body}`, sources };
}

/**
 * Answers one question, streaming the text through onDelta.
 * @returns {Promise<{ threadId, messageId, sources, cached }>}
 */
export async function askAssistant({ user, programId, moduleId = null, threadId = null, question, onMeta, onDelta, signal }) {
  const view = await programView(user, programId); // checks enrolment
  if (moduleId) {
    const mod = view.modules.find((m) => m.id === moduleId);
    if (!mod) throw new AppError('Module not found.', 404);
    if (!mod.unlocked) throw new AppError('Finish the earlier modules first to open this one.', 403);
  }
  if ((await answersToday(user.id)) >= config.limits.assistantQuestionsPerDay) {
    throw new AppError(`You have reached today's limit of ${config.limits.assistantQuestionsPerDay} questions. It resets at midnight IST.`, 429);
  }

  const thread = threadId || crypto.randomUUID();
  const history = threadId
    ? (await prisma.assistant_messages.findMany({
        where: { thread_id: threadId, user_id: user.id },
        orderBy: { created_at: 'desc' },
        take: HISTORY_MESSAGES,
      })).reverse()
    : [];

  const { section, sources: lessonSources } = await moduleMaterial(moduleId);

  // Website extracts for this question (published chunks only)
  const [queryVector] = await embedTexts([question], 'RETRIEVAL_QUERY');
  const chunks = await hybridSearch({ productId: view.program.product.id, query: question, queryVector, limit: PAGE_RESULTS });
  const pageSources = chunks.map((c, i) => ({
    n: lessonSources.length + i + 1,
    kind: 'page',
    title: c.metadata?.title || c.metadata?.url || 'Website',
    url: c.metadata?.url || null,
  }));
  const sources = [...lessonSources, ...pageSources];
  onMeta?.({ threadId: thread, sources });

  const facts = loadProductData((await prisma.products.findUnique({ where: { id: view.program.product.id } })).slug, 'product', {});
  const prompt = loadPrompt(PROMPT.name, PROMPT.version);
  const system = renderPrompt(prompt.text, {
    program_name: view.program.name,
    product_name: view.program.product.name,
    pricing_rule: facts.pricing_rule || 'the prices stated in the material.',
    module_section: section,
  });
  const extracts = chunks
    .map((c, i) => `<website_extract n="${pageSources[i].n}" url="${c.metadata?.url || ''}">\n${c.content}\n</website_extract>`)
    .join('\n\n');
  const messages = [
    ...history.map((m) => ({ role: m.role, content: m.content })),
    { role: 'user', content: `${extracts || '(No website extracts matched this question.)'}\n\n<learner_question>\n${question}\n</learner_question>` },
  ];

  const result = await streamAI({
    route: 'assistant_answer',
    system,
    messages,
    promptVersion: prompt.version,
    userId: user.id,
    conversationTurn: history.length === 0 ? 1 : history.length / 2 + 1,
    onDelta,
    signal,
  });

  const [, answer] = await prisma.$transaction([
    prisma.assistant_messages.create({
      data: { user_id: user.id, program_id: programId, module_id: moduleId, thread_id: thread, role: 'user', content: question },
    }),
    prisma.assistant_messages.create({
      data: {
        user_id: user.id,
        program_id: programId,
        module_id: moduleId,
        thread_id: thread,
        role: 'assistant',
        content: result.text,
        sources,
        model: result.model,
        cached: result.cached,
        cache_key: result.cacheKey,
      },
    }),
  ]);
  return { threadId: thread, messageId: answer.id, sources, cached: result.cached };
}

/** Thumbs up/down on an answer. A thumbs-down removes the cached copy so it is not served again. */
export async function rateAnswer({ user, messageId, rating, comment = null }) {
  const answer = await prisma.assistant_messages.findFirst({ where: { id: messageId, user_id: user.id, role: 'assistant' } });
  if (!answer) throw new AppError('Answer not found.', 404);
  await prisma.feedback.create({
    data: { user_id: user.id, target_type: 'answer', target_id: answer.id, rating, comment },
  });
  if (rating < 0 && answer.cache_key) {
    await prisma.ai_cache.deleteMany({ where: { cache_key: answer.cache_key } });
  }
  return { ok: true };
}
