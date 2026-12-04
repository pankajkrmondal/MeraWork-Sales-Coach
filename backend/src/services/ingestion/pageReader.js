/**
 * Reads one web page as clean text (G2c).
 *
 * Read modes (product setting website.fetch_mode):
 *   auto     plain HTTP first; the headless browser only when the page looks
 *            JavaScript-built (almost no text, an empty app root, "enable JavaScript")
 *   http     plain HTTP only (as before G2c)
 *   browser  always the headless browser
 */
import { fetchWithFinalUrl } from './fetchPage.js';
import { fetchRenderedHtml } from './browserFetch.js';
import { extractTitle, htmlToText } from './htmlToText.js';

export const FETCH_MODES = Object.freeze(['auto', 'http', 'browser']);
export const MIN_TEXT_CHARS = 250;

// Empty mount points of the common front-end frameworks
const EMPTY_APP_ROOT = /<div[^>]+id=["'](?:root|app|__next|__nuxt|svelte|q-app)["'][^>]*>\s*<\/div>/i;
const NEEDS_JS = /(?:enable|turn on|activate)\s+javascript|javascript\s+(?:is\s+)?(?:required|disabled)|requires\s+javascript/i;

/** True when plain-HTTP HTML is probably a JavaScript shell and should be rendered. */
export function needsBrowser(html, text) {
  const length = (text || '').replace(/\s+/g, ' ').trim().length;
  if (length < MIN_TEXT_CHARS) return true;
  if (EMPTY_APP_ROOT.test(html) && length < 1000) return true;
  if (NEEDS_JS.test(text) && length < 1500) return true;
  return false;
}

/**
 * @returns {Promise<{ html: string, text: string, title: string|null, via: 'http'|'browser', finalUrl: string }>}
 */
export async function readPage(url, { mode = 'auto' } = {}) {
  if (mode !== 'browser') {
    const { text: html, finalUrl } = await fetchWithFinalUrl(url);
    const text = htmlToText(html);
    if (mode === 'http' || !needsBrowser(html, text)) {
      return { html, text, title: extractTitle(html), via: 'http', finalUrl };
    }
  }
  const { html, finalUrl } = await fetchRenderedHtml(url);
  return { html, text: htmlToText(html), title: extractTitle(html), via: 'browser', finalUrl };
}
