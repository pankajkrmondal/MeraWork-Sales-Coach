import crypto from 'node:crypto';

/** SHA-256 hex digest of a string. */
export function sha256(text) {
  return crypto.createHash('sha256').update(String(text), 'utf8').digest('hex');
}

/** JSON.stringify with sorted object keys, so equal inputs always hash the same. */
export function stableStringify(value) {
  if (value === null || typeof value !== 'object') return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(stableStringify).join(',')}]`;
  const keys = Object.keys(value).filter((k) => value[k] !== undefined).sort();
  return `{${keys.map((k) => `${JSON.stringify(k)}:${stableStringify(value[k])}`).join(',')}}`;
}

/** Hash of any JSON-like value, independent of key order. */
export function hashValue(value) {
  return sha256(stableStringify(value));
}
