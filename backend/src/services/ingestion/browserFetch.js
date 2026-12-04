/**
 * Headless-browser page fetch for websites that build their text with JavaScript
 * (G2c). Uses Playwright's Chromium, loaded only when first needed, so the API never
 * loads it. One browser per process, closed after a short idle time or by
 * closeBrowser() at the end of a sync.
 *
 * Setup on each machine: `npx playwright install chromium` in backend/
 * (Linux servers: `npx playwright install --with-deps chromium`, needs sudo).
 */
import logger from '../../config/logger.js';

// Generic client name; never send personal or project details to outside sites.
const USER_AGENT = 'Mozilla/5.0 (compatible; SalesCoachBot/0.1; +content indexing)';
const IDLE_CLOSE_MS = 60_000;
// Images, fonts and media are never needed for the text
const BLOCKED = new Set(['image', 'font', 'media']);

let browserPromise = null;
let idleTimer = null;

async function getBrowser() {
  if (!browserPromise) {
    browserPromise = (async () => {
      let chromium;
      try {
        ({ chromium } = await import('playwright'));
      } catch {
        throw new Error('The browser reader is not installed. Run "npm install" and "npx playwright install chromium" in backend.');
      }
      try {
        return await chromium.launch({ headless: true });
      } catch (err) {
        throw new Error(`Could not start the headless browser (run "npx playwright install chromium" in backend): ${err.message.split('\n')[0]}`);
      }
    })();
    browserPromise.catch(() => { browserPromise = null; });
  }
  return browserPromise;
}

function scheduleIdleClose() {
  clearTimeout(idleTimer);
  idleTimer = setTimeout(() => { closeBrowser().catch(() => {}); }, IDLE_CLOSE_MS);
  idleTimer.unref?.();
}

/**
 * Loads the page in Chromium, waits for its scripts to settle, and returns the
 * rendered HTML and the final URL (after redirects).
 */
export async function fetchRenderedHtml(url, { timeoutMs = 45_000, settleMs = 8_000 } = {}) {
  const browser = await getBrowser();
  clearTimeout(idleTimer);
  const context = await browser.newContext({ userAgent: USER_AGENT, javaScriptEnabled: true, serviceWorkers: 'block' });
  try {
    await context.route('**/*', (route) => (BLOCKED.has(route.request().resourceType()) ? route.abort() : route.continue()));
    const page = await context.newPage();
    const res = await page.goto(url, { waitUntil: 'domcontentloaded', timeout: timeoutMs });
    if (res && res.status() >= 400) throw new Error(`GET ${url} returned ${res.status()}`);
    // Most sites settle within a few seconds; some keep polling, so cap the wait
    await page.waitForLoadState('networkidle', { timeout: settleMs }).catch(() => {});
    return { html: await page.content(), finalUrl: page.url() };
  } finally {
    await context.close().catch(() => {});
    scheduleIdleClose();
  }
}

export async function closeBrowser() {
  clearTimeout(idleTimer);
  const pending = browserPromise;
  browserPromise = null;
  if (!pending) return;
  try {
    const browser = await pending;
    await browser.close();
  } catch (err) {
    logger.debug?.('Browser close failed', { error: err.message });
  }
}
