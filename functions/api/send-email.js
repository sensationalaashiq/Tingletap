// Cloudflare Pages Function: /api/send-email
// Owner Email Center — sends branded transactional emails via Brevo.

import {
  buildCorsHeaders,
  emptyResponse,
  extractBearerToken,
  jsonResponse,
  parseJsonBody,
  sanitizeString,
} from '../../cf-lib/http.js';
import { verifyToken } from '../../cf-lib/firebaseWorkers.js';
import { buildCustomEmailHtml, sendViaBrevo } from '../../cf-lib/emailTemplates.js';
import { createLogger } from '../../cf-lib/logger.js';

export async function onRequest(context) {
  const { request, env } = context;
  const log = createLogger(env);
  const cors = buildCorsHeaders(request, env, { methods: 'POST, OPTIONS' });

  if (request.method === 'OPTIONS') return emptyResponse(204, cors);
  if (request.method !== 'POST') return jsonResponse({ error: 'Method not allowed' }, 405, cors);

  if (!env.BREVO_API_KEY) {
    log.error('BREVO_API_KEY not set');
    return jsonResponse({ error: 'Email service not configured' }, 500, cors);
  }

  const token = extractBearerToken(request);
  if (!token) {
    return jsonResponse({ error: 'Missing authorization header' }, 401, cors);
  }

  const v = await verifyToken(token, ['owner'], env);
  if (!v.ok) {
    log.warn('Auth failed for send-email', { err: v.err });
    return jsonResponse({ error: v.err }, 403, cors);
  }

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
    return jsonResponse({ error: 'Invalid JSON body' }, 400, cors);
  }

  const recipientEmail = sanitizeString(body.recipientEmail, 254);
  const recipientName  = sanitizeString(body.recipientName, 100);
  const subject        = sanitizeString(body.subject, 255);
  const message        = sanitizeString(body.message, 50000);
  const theme          = sanitizeString(body.theme || 'purple', 32);

  if (!recipientEmail || !subject || !message) {
    return jsonResponse({ error: 'Missing required fields: recipientEmail, subject, message' }, 400, cors);
  }

  const date = new Date().toLocaleDateString('en-US', {
    weekday: 'long', year: 'numeric', month: 'long', day: 'numeric',
  });

  const html = buildCustomEmailHtml({
    appName,
    subject,
    message,
    senderName: v.displayName,
    senderEmail: sender.email,
    recipientName,
    date,
    theme,
  });

  try {
    const brData = await sendViaBrevo({
      sender: { name: `${v.displayName} — ${appName}`, email: sender.email },
      to: [{ email: recipientEmail, name: recipientName || `${appName} Member` }],
      replyTo: { email: sender.email, name: `${v.displayName} — ${appName}` },
      subject,
      htmlContent: html,
      textContent: `${subject}\n\nDear ${recipientName || `${appName} Member`},\n\n${message}\n\nRegards,\n${v.displayName}\nOwner · Godfather · ${appName}™\n${sender.email}`,
      tags: ['owner-email-center', `sender-${v.displayName.toLowerCase()}`, `theme-${theme}`],
    }, env);

    log.info('Owner email sent', {
      sender: sender.email,
      to: recipientEmail.replace(/(.{2}).+(@.+)/, '$1***$2'),
      subject,
      theme,
      messageId: brData.messageId,
    });
    return jsonResponse({ ok: true, messageId: brData.messageId, sender: sender.email }, 200, cors);
  } catch (err) {
    if (err.httpStatus) {
      log.error('Brevo error for send-email', { status: err.httpStatus, detail: err.brevoData?.message });
      return jsonResponse({ error: 'Email delivery failed', detail: err.brevoData?.message }, 502, cors);
    }
    log.error('Network error calling Brevo for send-email', { message: err.message });
    return jsonResponse({ error: 'Email delivery network error' }, 502, cors);
  }
}
