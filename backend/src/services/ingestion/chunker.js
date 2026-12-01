/** Rough token estimate: about 4 characters per token for English. */
export function estimateTokens(text) {
  return Math.ceil(text.length / 4);
}

function splitLongParagraph(paragraph, maxTokens) {
  const sentences = paragraph.match(/[^.!?]+[.!?]+(\s|$)|[^.!?]+$/g) || [paragraph];
  const parts = [];
  let current = '';
  for (const sentence of sentences) {
    if (current && estimateTokens(current + sentence) > maxTokens) {
      parts.push(current.trim());
      current = '';
    }
    current += sentence;
  }
  if (current.trim()) parts.push(current.trim());
  return parts;
}

/**
 * Splits text into chunks of roughly 300–600 tokens on paragraph boundaries
 * (Road-Map doc 09, step 1.4). Paragraphs longer than maxTokens are split by sentence.
 */
export function chunkText(text, { targetTokens = 450, maxTokens = 600 } = {}) {
  const paragraphs = text
    .split(/\n\s*\n/)
    .map((p) => p.trim())
    .filter(Boolean)
    .flatMap((p) => (estimateTokens(p) > maxTokens ? splitLongParagraph(p, maxTokens) : [p]));

  const chunks = [];
  let current = [];
  let tokens = 0;
  for (const p of paragraphs) {
    const t = estimateTokens(p);
    if (current.length && tokens + t > maxTokens) {
      chunks.push(current.join('\n\n'));
      current = [];
      tokens = 0;
    }
    current.push(p);
    tokens += t;
    if (tokens >= targetTokens) {
      chunks.push(current.join('\n\n'));
      current = [];
      tokens = 0;
    }
  }
  if (current.length) chunks.push(current.join('\n\n'));
  return chunks;
}
