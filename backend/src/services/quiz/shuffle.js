import crypto from 'node:crypto';

/**
 * Shuffles answer options for one attempt. The correct answer is stored as text
 * (never as an index), and the index is worked out here after shuffling, so a
 * learner cannot memorise "option 5" between attempts (Nov 30 call).
 * @returns {{ options: string[], order: number[], correctIndex: number }}
 */
export function shuffleOptions(options, correctOptionText) {
  const order = options.map((_, i) => i);
  for (let i = order.length - 1; i > 0; i -= 1) {
    const j = crypto.randomInt(i + 1);
    [order[i], order[j]] = [order[j], order[i]];
  }
  const shuffled = order.map((i) => options[i]);
  const correctIndex = shuffled.findIndex((o) => o.trim() === correctOptionText.trim());
  if (correctIndex === -1) throw new Error('Correct answer text is not one of the options');
  return { options: shuffled, order, correctIndex };
}
