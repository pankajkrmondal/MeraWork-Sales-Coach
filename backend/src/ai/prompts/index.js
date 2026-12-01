import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const DIR = path.dirname(fileURLToPath(import.meta.url));
const cache = new Map();

/**
 * Loads a versioned prompt file, e.g. loadPrompt('segment_profile', 1) reads
 * segment_profile.v1.md. Returns the text and a version label that is stored
 * with every AI output, so any output can be traced to the prompt that made it.
 */
export function loadPrompt(name, version) {
  const key = `${name}@v${version}`;
  if (!cache.has(key)) {
    const file = path.join(DIR, `${name}.v${version}.md`);
    cache.set(key, fs.readFileSync(file, 'utf8'));
  }
  return { text: cache.get(key), version: key };
}

/** Replaces {{name}} placeholders. Unknown placeholders throw, so typos never reach the model. */
export function renderPrompt(text, vars = {}) {
  return text.replace(/\{\{\s*(\w+)\s*\}\}/g, (_, name) => {
    if (!(name in vars)) throw new Error(`Missing prompt variable: ${name}`);
    return String(vars[name]);
  });
}
