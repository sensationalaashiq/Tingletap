// Cloudflare Pages Function: /api/email-action
// Owner reply/forward handler — verifies owner auth, sends via Brevo, writes to Firestore.

import {
  buildCorsHeaders,
  emptyResponse,
  extractBearerToken,
  getClientIP,
  jsonResponse,
  parseJsonBody,
  sanitizeString,
  validateEmail,
} from '../../cf-lib/http.js';
import {
  verifyToken,
  firestoreRateLimitCheck,
  getServiceAccountToken,
  fsGet,
  fsSet,
  fsPatch,
} from '../../cf-lib/firebaseWorkers.js';
import { buildReplyHtml, getThemeKeyBySubject, sendViaBrevo } from '../../cf-lib/emailTemplates.js';
import { createLogger } from '../../cf-lib/logger.js';

export async function onRequest(context) {
  const { request, env } = context;
  const log = createLogger(env);
  const cors = buildCorsHeaders(request, env, { methods: 'POST, OPTIONS' });

  if (request.method === 'OPTIONS') return emptyResponse(204, cors);
  if (request.method !== 'POST') return jsonResponse({ error: 'Method not allowed' }, 405, cors);

  const ip = getClientIP(request);
  const rl = await firestoreRateLimitCheck(`email-action:${ip}`, 30, 60 * 60 * 1000, env);
  if (!rl.ok) {
    return jsonResponse({ error: `Rate limited. Retry in ${rl.retryAfter}s.` }, 429, cors);
  }

  const token = extractBearerToken(request);
  if (!token) return jsonResponse({ error: 'Missing auth' }, 401, cors);

  const v = await verifyToken(token, ['owner'], env);
  if (!v.ok) return jsonResponse({ error: v.err }, 403, cors);

  const appName = env.BREVO_SENDER_NAME || 'App';
  const defaultSenderEmail = env.OWNER_DEFAULT_EMAIL || 'admin@tingletap.com';
  const OWNER_MAP = {
    VyomAI: { email: 'support@tingletap.com', name: `VyomAI — ${appName}` },
    Blurry: { email: 'admin@tingletap.com',   name: `Blurry — ${appName}` },
  };
  const sender = OWNER_MAP[v.displayName] || {
    email: defaultSenderEmail,
    name: `${v.displayName} — ${appName}`,
  };

  let body;
  try {
    body = await parseJsonBody(request);
  } catch {
    return jsonResponse({ error: 'Invalid JSON' }, 400, cors);
  }

  const action          = body.action;
  const emailId         = sanitizeString(body.emailId, 128);
  const replyBody       = sanitizeString(body.body, 50000);
  const recipientEmail  = sanitizeString(body.recipientEmail || '', 254);
  const recipientName   = sanitizeString(body.recipientName  || '', 100);
  const subjectOverride = sanitizeString(body.subject        || '', 255);

  if (!['reply', 'forward'].includes(action)) return jsonResponse({ error: 'Invalid action' }, 400, cors);
  if (!replyBody) return jsonResponse({ error: 'Body is required' }, 400, cors);

  try {
    const saToken = await getServiceAccountToken(env);
    const parent = emailId ? await fsGet(`ownerEmails/${emailId}`, saToken, env) : null;

    const toEmail = action === 'reply'
      ? (parent?.replyTo?.email || parent?.from?.email || recipientEmail)
      : recipientEmail;
    const toName = action === 'reply'
      ? (parent?.from?.name || 'User')
      : recipientName;
    const subject = action === 'reply'
      ? `Re: ${parent?.subject || subjectOverride}`
      : (subjectOverride || `Fwd: ${parent?.subject || ''}`);

    if (!validateEmail(toEmail)) {
      return jsonResponse({ error: 'Invalid recipient email' }, 400, cors);
    }

    const themeKey = getThemeKeyBySubject(parent?.subject || subjectOverride || '');
    let originalDate = '';
    if (parent?.createdAt) {
      const tsMs = typeof parent.createdAt === 'string'
        ? Date.parse(parent.createdAt)
        : (parent.createdAt?.seconds ? parent.createdAt.seconds * 1000 : NaN);
      if (!Number.isNaN(tsMs)) {
        originalDate = new Date(tsMs).toLocaleDateString('en-US', { month: 'long', day: 'numeric', year: 'numeric' });
      }
    }

    const html = buildReplyHtml({
      appName,
      subject,
      replyBody,
      originalFrom: parent?.from?.email || '',
      originalDate,
      originalBody: action === 'forward' ? parent?.body : '',
      senderName: v.displayName,
      senderEmail: sender.email,
      themeKey,
    });

    const brevoResult = await sendViaBrevo({
      sender: { name: sender.name, email: sender.email },
      to: [{ email: toEmail, name: toName }],
      replyTo: { email: sender.email, name: sender.name },
      subject,
      htmlContent: html,
      textContent: `${replyBody}\n\n---\n${v.displayName} · Owner · ${appName}™\n${sender.email}`,
      tags: ['owner-email-center', action, `theme-${themeKey}`],
    }, env);

    const newEmailId = `${Date.now()}_${Math.random().toString(36).slice(2, 9)}`;
    await fsSet(`ownerEmails/${newEmailId}`, {
      threadId: parent?.threadId || newEmailId,
      ownerInbox: v.displayName,
      folder: 'sent',
      from: { name: v.displayName, email: sender.email },
      to: [{ name: toName, email: toEmail }],
      replyTo: { email: sender.email, name: sender.name },
      subject,
      body: replyBody,
      htmlBody: html,
      read: true,
      starred: false,
      replied: false,
      forwarded: false,
      source: action,
      parentEmailId: emailId || null,
      createdAt: { __serverTimestamp: true },
      labels: [],
      messageId: brevoResult?.messageId || null,
    }, saToken, env);

    if (parent && emailId) {
      await fsPatch(`ownerEmails/${emailId}`, {
        [action === 'reply' ? 'replied' : 'forwarded']: true,
      }, saToken, env);
    }

    const maskEmail = e => (typeof e === 'string' && e.includes('@'))
      ? e.replace(/^(.{1,3})(.*)(@.*)$/, (_, a, b, c) => a + '*'.repeat(Math.min(b.length, 4)) + c)
      : '?';
    log.info(`Owner email ${action} sent`, {
      sender: maskEmail(sender.email),
      to: maskEmail(toEmail),
      theme: themeKey,
    });

    return jsonResponse({ ok: true, messageId: brevoResult?.messageId }, 200, cors);
  } catch (err) {
    log.error(`email-action ${action} failed`, { message: err.message });
    return jsonResponse({ error: 'Email action failed', detail: err.message }, 502, cors);
  }
}
