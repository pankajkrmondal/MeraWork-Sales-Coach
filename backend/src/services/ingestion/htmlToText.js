import { convert } from 'html-to-text';

/**
 * Product screenshots built in HTML (mock dashboards and reports with sample
 * people, device counts and hours) are marked role="img" with an aria-label.
 * Their inner text is invented sample data and must never reach generation, so
 * each one is replaced by its label, e.g. "[Screen: Project Report with
 * estimated, logged and final hours]", which is a true statement about the product.
 */
function formatScreen(elem, walk, builder) {
  const label = (elem.attribs?.['aria-label'] || '').replace(/\s+/g, ' ').trim();
  if (!label) return;
  builder.openBlock({ leadingLineBreaks: 2 });
  builder.addInline(`[Screen: ${label}]`);
  builder.closeBlock({ trailingLineBreaks: 2 });
}

const OPTIONS = {
  wordwrap: false,
  formatters: { screen: formatScreen },
  selectors: [
    { selector: 'nav', format: 'skip' },
    { selector: 'header', format: 'skip' },
    { selector: 'footer', format: 'skip' },
    { selector: 'script', format: 'skip' },
    { selector: 'style', format: 'skip' },
    { selector: 'noscript', format: 'skip' },
    { selector: 'form', format: 'skip' },
    { selector: 'img', format: 'skip' },
    { selector: 'svg', format: 'skip' },
    // Mock UI screenshots: keep only the label (see formatScreen)
    { selector: '[role=img]', format: 'screen' },
    // Interactive widgets (cost calculators): controls and live results are empty or sample values
    { selector: 'button', format: 'skip' },
    { selector: 'input', format: 'skip' },
    { selector: 'select', format: 'skip' },
    { selector: '[aria-live]', format: 'skip' },
    { selector: '[aria-hidden=true]', format: 'skip' },
    // Blog teaser cards change whenever a post is published; skipping them keeps
    // page hashes stable, so the daily sync does not flag unchanged pages
    { selector: 'article.pc', format: 'skip' },
    { selector: 'a', options: { ignoreHref: true } },
    { selector: 'h1', options: { uppercase: false } },
    { selector: 'h2', options: { uppercase: false } },
    { selector: 'h3', options: { uppercase: false } },
    { selector: 'table', format: 'dataTable', options: { uppercaseHeaderCells: false } },
  ],
};

// Call-to-action phrases ending in an arrow: "Learn more →", "Read the story →"
const ARROW_CTA = /\s*[A-Z][^.!?→\n]{0,40}→/g;
// Button labels left at the end of a banner sentence: "... All features included. Book a Free Demo See Pricing"
const TRAILING_BUTTONS = /(?<=[.!?])(?:\s+(?:Book a Free Demo|See Pricing|Talk to sales))+\s*$/i;
// Lines that are only a button or link label
const CTA_LINES = new Set([
  'start free',
  'talk to sales',
  'book a free demo',
  'see pricing',
  'export',
  'see more',
]);

/**
 * Line-level cleanup after HTML conversion: removes arrow CTAs, button-only
 * lines and empty list bullets (logo strips), then collapses blank lines.
 */
export function cleanPageText(text) {
  return text
    .split('\n')
    .map((line) => line.replace(ARROW_CTA, '').replace(TRAILING_BUTTONS, '').replace(/\s+$/, ''))
    .filter((line) => {
      const t = line.trim();
      if (/^(\*|\d+\.)$/.test(t)) return false; // bullet with no text
      if (CTA_LINES.has(t.toLowerCase())) return false;
      return true;
    })
    .join('\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

/** Page title from <title>, without the " | Site name" suffix. */
export function extractTitle(html) {
  const m = html.match(/<title[^>]*>([\s\S]*?)<\/title>/i);
  if (!m) return null;
  return convert(m[1], { wordwrap: false }).split(/\s+[|–-]\s+/)[0].trim() || null;
}

/** Main readable text of a page: navigation, chrome, mock screens, widgets and CTAs removed. */
export function htmlToText(html) {
  const main = (html.match(/<main[\s\S]*?<\/main>/i)?.[0] || html)
    // "Read the story<span aria-hidden="true"> &rarr;</span>": keep the arrow so
    // cleanPageText can recognise the phrase as a call to action
    .replace(/<span[^>]*aria-hidden=["']true["'][^>]*>\s*(?:&rarr;|→)\s*<\/span>/gi, ' →');
  return cleanPageText(
    convert(main, OPTIONS)
      .replace(/[ \t]+\n/g, '\n')
      .replace(/\n{3,}/g, '\n\n'),
  );
}
