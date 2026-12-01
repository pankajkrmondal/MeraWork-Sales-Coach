// Day-1 AI checks (doc 10, Part C). Costs a few cents. Needs the database
// (calls are logged to ai_usage_log, which is part of what is being checked).
//   1. every configured model exists on OpenRouter
//   2. remaining OpenRouter credit (key limit and account balance)
//   3. one tiny structured-output call per tier through the gateway; tokens and cost logged
//   4. one embedding: 768 values, length 1
// Usage: npm run check:ai
import { z } from 'zod';
import config from '../src/config/index.js';
import prisma, { connectDatabase, disconnectDatabase } from '../src/config/database.js';
import { checkConfiguredModels } from '../src/ai/healthCheck.js';
import { getRemainingCreditUsd } from '../src/ai/openrouter.js';
import { callAI } from '../src/ai/gateway.js';
import { embedTexts } from '../src/ai/embeddings.js';

const results = [];
const record = (name, ok, detail) => {
  results.push({ name, ok, detail });
  console.log(`${ok ? '✅' : '❌'} ${name}${detail ? ` — ${detail}` : ''}`);
};

await connectDatabase();
console.log(`Environment: ${config.env}; key alias: ${config.ai.keyAlias}\n`);

try {
  const health = await checkConfiguredModels();
  record('Configured models exist on OpenRouter', health.ok, health.missing.map((m) => m.id).join(', ') || 'all found');
} catch (err) {
  record('Configured models exist on OpenRouter', false, err.message);
}

try {
  const credit = await getRemainingCreditUsd();
  const floor = config.ai.atsBalanceFloorUsd;
  record('OpenRouter credit above ATS floor', credit > floor, `$${credit === Infinity ? '∞' : credit.toFixed(2)} left, floor $${floor}`);
} catch (err) {
  record('OpenRouter credit readable', false, err.message);
}

const pingSchema = z.object({ answer: z.string(), number: z.number() });
for (const tier of ['tier1', 'tier2', 'tier3']) {
  try {
    const started = Date.now();
    const { data, model, costUsd } = await callAI({
      route: `health_ping_${tier}`,
      system: 'Reply with JSON only.',
      messages: [{ role: 'user', content: 'Return {"answer":"ok","number":7}.' }],
      schema: pingSchema,
      schemaName: 'ping',
      promptVersion: 'health_ping@v1',
    });
    const last = await prisma.ai_usage_log.findFirst({ where: { route: `health_ping_${tier}`, status: 'ok' }, orderBy: { id: 'desc' } });
    const tokensLogged = last && last.input_tokens > 0 && last.output_tokens > 0;
    record(
      `${tier} structured call`,
      data.answer === 'ok' && tokensLogged,
      `${model}, ${Date.now() - started} ms, $${costUsd.toFixed(5)}, tokens logged: ${tokensLogged ? 'yes' : 'NO'}, cached tokens: ${last?.cached_tokens ?? 0}`,
    );
  } catch (err) {
    record(`${tier} structured call`, false, err.message);
  }
}

try {
  const [vector] = await embedTexts(['MeraWork tracks active and idle time for remote teams.']);
  const norm = Math.sqrt(vector.reduce((s, v) => s + v * v, 0));
  record('Embedding dimensions and normalisation', vector.length === config.ai.gemini.embeddingDims && Math.abs(norm - 1) < 1e-6,
    `${vector.length} dims, length ${norm.toFixed(6)}`);
} catch (err) {
  record('Embedding dimensions and normalisation', false, err.message);
}

await disconnectDatabase();
const failed = results.filter((r) => !r.ok).length;
console.log(`\n${results.length - failed}/${results.length} checks passed.`);
process.exitCode = failed ? 1 : 0;
