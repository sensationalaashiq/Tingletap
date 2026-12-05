// Cloudflare Pages Function: /api/contact
// POST body: { name, email, subject, message, route: 'support'|'administration' }

import {
  buildCorsHeaders,
  emptyResponse,
  getClientIP,
  jsonResponse,
  parseJsonBody,
  sanitizeString,
  validateEmail,
} from '../../cf-lib/http.js';
import {
  firestoreRateLimitCheck,
  fsSet,
  getOptionalServiceAccountToken,
} from '../../cf-lib/firebaseWorkers.js';
import { buildContactHtml, getThemeKeyBySubject, EMAIL_THEMES, sendViaBrevo } from '../../cf-lib/emailTemplates.js';

export async function onRequest(context) {
  const { request, env } = context;
  const cors = buildCorsHeaders(request, env, { methods: 'POST, OPTIONS', headers: 'Content-Type' });

  if (request.method === 'OPTIONS') return emptyResponse(204, cors);
  if (request.method !== 'POST') return jsonResponse({ error: 'Method not allowed' }, 405, cors);

  const ip = getClientIP(request);
  const rl = await firestoreRateLimitCheck(`contact:${ip}`, 5, 60 * 60 * 1000, env);
  if (!rl.ok) {
    return jsonResponse({ error: `Too many messages. Try again in ${rl.retryAfter}s.` }, 429, cors);
  }

  let body;
  try {
    body = await parseJsonBody(request);
  } catch {
    return jsonResponse({ error: 'Invalid JSON' }, 400, cors);
  }

  const name    = sanitizeString(body.name, 100);
  const email   = sanitizeString(body.email, 254);
  const subject = sanitizeString(body.subject, 255);
  const message = sanitizeString(body.message, 10000);
  const route   = ['support', 'administration'].includes(body.route) ? body.route : 'support';

  if (!name || name.length < 2)        return jsonResponse({ error: 'Name is required (min 2 chars)' }, 400, cors);
  if (!validateEmail(email))           return jsonResponse({ error: 'Valid email is required' }, 400, cors);
  if (!subject || subject.length < 3)  return jsonResponse({ error: 'Subject is required' }, 400, cors);
  if (!message || message.length < 10) return jsonResponse({ error: 'Message is too short' }, 400, cors);

  const appName = env.BREVO_SENDER_NAME || 'App';
  const ROUTE_MAP = {
    support:        { ownerInbox: 'VyomAI', toEmail: 'support@tingletap.com', toName: `VyomAI — ${appName}` },
    administration: { ownerInbox: 'Blurry', toEmail: 'admin@tingletap.com',   toName: `Blurry — ${appName}` },
  };
  const target = ROUTE_MAP[route];
  const theme = EMAIL_THEMES[getThemeKeyBySubject(subject)];
  const emailId = `${Date.now()}_${Math.random().toString(36).slice(2, 9)}`;
  const date = new Date().toLocaleDateString('en-IN', {
    weekday: 'long', year: 'numeric', month: 'long', day: 'numeric', timeZone: 'Asia/Kolkata',
  });
  const html = buildContactHtml({ appName, name, email, subject, message, route, date, theme });
  const text = `Contact Form · ${route === 'administration' ? 'Administration' : 'Support Team'}\n\nFrom: ${name} <${email}>\nDate: ${date}\n\n${message}\n\n---\nDeveloped by Adrashtra · Loved by India\n© 2026 ${appName}™`;

  let firestoreOk = false;
  try {
    const saToken = await getOptionalServiceAccountToken(env);
    if (saToken) {
      await fsSet(`ownerEmails/${emailId}`, {
        threadId: emailId,
        ownerInbox: target.ownerInbox,
        folder: 'inbox',
        from: { name, email },
        to: [{ name: target.toName, email: target.toEmail }],
        replyTo: { email, name },
        subject,
        body: message,
        htmlBody: html,
        read: false,
        starred: false,
        replied: false,
        forwarded: false,
        source: 'contact_form',
        createdAt: { __serverTimestamp: true },
        labels: [],
        parentEmailId: null,
        senderIp: ip,
      }, saToken, env);
      firestoreOk = true;
    }
  } catch (err) {
    console.error('[contact] Firestore write failed (continuing):', err.message);
  }

  try {
    await sendViaBrevo({
      to: [{ email: target.toEmail, name: target.toName }],
      replyTo: { email, name },
      subject: `[Contact · ${route === 'administration' ? 'Admin' : 'Support'}] ${subject}`,
      htmlContent: html,
      textContent: text,
      tags: ['contact-form'],
    }, env);
  } catch (err) {
    console.error('[contact] Brevo send failed:', err.message);
    if (!firestoreOk) {
      return jsonResponse({ error: 'Failed to send your message. Please try again later.' }, 502, cors);
    }
  }

  return jsonResponse({
    ok: true,
    message: 'Message sent successfully. We will respond within 2–4 hours.',
    inboxSaved: firestoreOk,
  }, 200, cors);
}
