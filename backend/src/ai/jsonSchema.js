import { z } from 'zod';

/**
 * Converts a zod schema into the JSON Schema shape strict structured outputs expect:
 * no "$schema" key, and every object closed with additionalProperties: false.
 */
export function toStrictJsonSchema(schema) {
  const json = z.toJSONSchema(schema);
  delete json.$schema;
  closeObjects(json);
  return json;
}

function closeObjects(node) {
  if (!node || typeof node !== 'object') return;
  if (Array.isArray(node)) {
    node.forEach(closeObjects);
    return;
  }
  if (node.type === 'object' && node.properties && node.additionalProperties === undefined) {
    node.additionalProperties = false;
  }
  for (const value of Object.values(node)) closeObjects(value);
}
