/**
 * Overall readiness is computed in code, never by the model (Road-Map doc 08 section 3).
 *   overall = Σ(weight × score) / Σ weight
 * Concept doc example, equal weights: (92 + 85 + 78 + 65 + 88 + 70) / 6 = 79.7 → below 80.
 */

/**
 * @param {{key:string, score:number}[]} scores  per-dimension scores, 0–100
 * @param {{key:string, weight:number|string}[]} dimensions  rubric_dimensions rows
 * @returns {number} overall percentage, one decimal place
 */
export function computeOverall(scores, dimensions) {
  const byKey = new Map(scores.map((s) => [s.key, Number(s.score)]));
  let weighted = 0;
  let totalWeight = 0;
  for (const d of dimensions) {
    const score = byKey.get(d.key);
    if (score === undefined || Number.isNaN(score)) {
      throw new Error(`Missing score for dimension "${d.key}"`);
    }
    const w = Number(d.weight);
    weighted += w * score;
    totalWeight += w;
  }
  if (!totalWeight) throw new Error('Rubric weights add up to zero');
  return Math.round((weighted / totalWeight) * 10) / 10;
}

/** Median of a list of numbers (certification is scored 3 times; doc 09 step 6.1). */
export function median(values) {
  if (!values.length) throw new Error('median of empty list');
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
}

/** "Ready" at or above the pass mark (default 80, doc 10 B10), otherwise "Training required". */
export function readinessBand(overall, passMark = 80) {
  return overall >= passMark ? 'ready' : 'training_required';
}
