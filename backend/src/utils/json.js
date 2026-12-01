/**
 * Parses model output as JSON. Accepts plain JSON or JSON wrapped in a
 * ```json fence. Returns { ok, value, error } and never throws.
 */
export function parseModelJson(text) {
  if (typeof text !== 'string' || !text.trim()) return { ok: false, error: 'empty output' };
  let body = text.trim();
  const fence = body.match(/^```(?:json)?\s*([\s\S]*?)\s*```$/i);
  if (fence) body = fence[1];
  try {
    return { ok: true, value: JSON.parse(body) };
  } catch (err) {
    return { ok: false, error: `invalid JSON: ${err.message}` };
  }
}
