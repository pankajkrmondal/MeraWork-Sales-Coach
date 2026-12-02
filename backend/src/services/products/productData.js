/**
 * Per-product settings kept as data files in prisma/data/<slug>.<name>.json
 * (segments, objection groups, product facts, course settings), so onboarding a
 * new product is adding files, not changing code.
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const DATA_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../prisma/data');

/** Returns the parsed file, or `fallback` when the product has no such file. */
export function loadProductData(slug, name, fallback = null) {
  const file = path.join(DATA_DIR, `${slug}.${name}.json`);
  if (!fs.existsSync(file)) return fallback;
  return JSON.parse(fs.readFileSync(file, 'utf8'));
}
