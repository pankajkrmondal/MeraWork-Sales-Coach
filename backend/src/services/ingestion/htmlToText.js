import { convert } from 'html-to-text';

const OPTIONS = {
  wordwrap: false,
  selectors: [
    { selector: 'nav', format: 'skip' },
    { selector: 'header', format: 'skip' },
    { selector: 'footer', format: 'skip' },
    { selector: 'script', format: 'skip' },
    { selector: 'style', format: 'skip' },
    { selector: 'noscript', format: 'skip' },
    { selector: 'form', format: 'skip' },
    { selector: 'img', format: 'skip' },
    { selector: 'a', options: { ignoreHref: true } },
    { selector: 'h1', options: { uppercase: false } },
    { selector: 'h2', options: { uppercase: false } },
    { selector: 'h3', options: { uppercase: false } },
    { selector: 'table', format: 'dataTable', options: { uppercaseHeaderCells: false } },
  ],
};

/** Page title from <title>, without the " | Site name" suffix. */
export function extractTitle(html) {
  const m = html.match(/<title[^>]*>([\s\S]*?)<\/title>/i);
  if (!m) return null;
  return convert(m[1], { wordwrap: false }).split(/\s+[|–-]\s+/)[0].trim() || null;
}

/** Main readable text of a page: navigation, header, footer, scripts and forms removed. */
export function htmlToText(html) {
  const main = html.match(/<main[\s\S]*?<\/main>/i)?.[0] || html;
  return convert(main, OPTIONS)
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}
