// Generic client name; never send personal or project details to outside sites.
const USER_AGENT = 'SalesCoachBot/0.1 (+content indexing)';

/** GET a URL as text, with a timeout. Throws on non-2xx. */
export async function fetchText(url, options = {}) {
  return (await fetchWithFinalUrl(url, options)).text;
}

/** Same as fetchText, plus the address after redirects (G2c: a redirect to another site is not a page of this one). */
export async function fetchWithFinalUrl(url, { timeoutMs = 30_000 } = {}) {
  const res = await fetch(url, {
    headers: { 'User-Agent': USER_AGENT, Accept: 'text/html,application/xml;q=0.9,*/*;q=0.8' },
    redirect: 'follow',
    signal: AbortSignal.timeout(timeoutMs),
  });
  if (!res.ok) throw new Error(`GET ${url} returned ${res.status}`);
  return { text: await res.text(), finalUrl: res.url || url };
}
