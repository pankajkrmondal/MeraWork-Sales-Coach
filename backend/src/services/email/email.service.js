/**
 * Outgoing email through Microsoft Graph (Outlook), as in the ATS
 * (ATS: services/emailNotification.service.js and onedrive.service.js getAccessToken):
 *  - app-only token by client credentials (SC_MS_TENANT_ID, SC_MS_CLIENT_ID,
 *    SC_MS_CLIENT_SECRET), cached until 5 minutes before it expires
 *  - POST /users/{SC_MS_SENDER_EMAIL}/sendMail (needs Mail.Send; the tenant's
 *    application access policy must allow this mailbox)
 *  - network errors retried up to 3 times; an HTTP rejection is not retried
 * Outside production, SC_EMAIL_REDIRECT_TO (if set) receives every email instead.
 * Outside production with Graph not configured, the message is written to the
 * server log so sign-up can still be tested; in production that is an error.
 */
import config from '../../config/index.js';
import logger from '../../config/logger.js';
import AppError from '../../utils/AppError.js';

const GRAPH = 'https://graph.microsoft.com/v1.0';
const NETWORK_ATTEMPTS = 3;
let cachedToken = null;
let tokenExpiry = 0;

export function emailConfigured() {
  const { msTenantId, msClientId, msClientSecret, sender } = config.email;
  return Boolean(msTenantId && msClientId && msClientSecret && sender);
}

async function fetchWithNetRetry(url, options) {
  for (let attempt = 1; ; attempt += 1) {
    try {
      return await fetch(url, { ...options, signal: AbortSignal.timeout(30_000) });
    } catch (err) {
      if (attempt >= NETWORK_ATTEMPTS) throw new Error(`Graph network error after ${attempt} attempts: ${err.message}`);
      logger.warn(`Graph email: network error on attempt ${attempt}/${NETWORK_ATTEMPTS}; retrying`, { error: err.message });
      await new Promise((r) => setTimeout(r, 1000 * attempt));
    }
  }
}

async function getAccessToken() {
  if (cachedToken && Date.now() < tokenExpiry) return cachedToken;
  const { msTenantId, msClientId, msClientSecret } = config.email;
  const res = await fetchWithNetRetry(`https://login.microsoftonline.com/${encodeURIComponent(msTenantId)}/oauth2/v2.0/token`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      client_id: msClientId,
      client_secret: msClientSecret,
      scope: 'https://graph.microsoft.com/.default',
      grant_type: 'client_credentials',
    }).toString(),
  });
  if (!res.ok) {
    const body = await res.json().catch(() => ({}));
    throw new Error(`Microsoft token request failed (${res.status}): ${body.error || ''} ${body.error_description?.split('\r\n')[0] || ''}`.trim());
  }
  const data = await res.json();
  cachedToken = data.access_token;
  tokenExpiry = Date.now() + data.expires_in * 1000 - 5 * 60_000;
  return cachedToken;
}

const escapeHtml = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

/** Plain text to simple HTML: paragraphs and line breaks, escaped. */
export function textToHtml(text) {
  const paragraphs = String(text).split(/\n{2,}/).map((p) => `<p>${escapeHtml(p).replace(/\n/g, '<br>')}</p>`);
  return `<div style="font-family:Calibri,Arial,sans-serif;font-size:14px;color:#333;line-height:1.6">${paragraphs.join('')}</div>`;
}

/**
 * @param {{ to: string, subject: string, text: string }} msg
 * @returns {Promise<{ delivered: boolean, logged: boolean }>}
 */
export async function sendEmail({ to, subject, text }) {
  if (!emailConfigured()) {
    if (config.isProd) throw new AppError('Email is not set up yet. Please try again later.', 503);
    logger.warn(`Email not sent (Microsoft Graph not configured in ${config.env}). To: ${to} | Subject: ${subject}\n${text}`);
    return { delivered: false, logged: true };
  }

  // SC_EMAIL_REDIRECT_TO may list several addresses (comma or semicolon separated);
  // Graph needs each one as its own recipient.
  const recipients = String(config.email.redirectTo || to)
    .split(/[,;]/)
    .map((a) => a.trim())
    .filter(Boolean);
  const message = {
    subject: config.email.redirectTo ? `[to ${to}] ${subject}` : subject,
    body: { contentType: 'HTML', content: textToHtml(text) },
    toRecipients: recipients.map((address) => ({ emailAddress: { address } })),
  };
  const res = await fetchWithNetRetry(`${GRAPH}/users/${encodeURIComponent(config.email.sender)}/sendMail`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${await getAccessToken()}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ message, saveToSentItems: true }),
  });
  if (!res.ok) {
    const body = await res.json().catch(() => ({}));
    const reason = body.error?.code || res.statusText;
    logger.error('Graph sendMail failed', { status: res.status, reason, message: body.error?.message });
    throw new AppError('We could not send the email just now. Please try again in a few minutes.', 502);
  }
  logger.info(`Email sent via Graph from ${config.email.sender}${config.email.redirectTo ? ' (redirected)' : ''}: ${subject}`);
  return { delivered: true, logged: false };
}
