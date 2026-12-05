// Cloudflare Pages Function: /api/receive-webhook
// Handles Brevo inbound email webhook (JSON format).

import {
  buildCorsHeaders,
  emptyResponse,
  getClientIP,
  jsonResponse,
  parseJsonBody,
  sanitizeString,
  timingSafeEqualStr,
} from '../../cf-lib/http.js';
import {
  firestoreRateLimitCheck,
  getServiceAccountToken,
  fsRunQuery,
  fsSet,
} from '../../cf-lib/firebaseWorkers.js';
import { createLogger } from '../../cf-lib/logger.js';

export async function onRequest(context) {
  const { request, env } = context;
  const log = createLogger(env);
  const cors = buildCorsHeaders(request, env, { methods: 'POST, OPTIONS', headers: 'Content-Type, x-brevo-signature, x-sib-signature, x-webhook-secret' });

  if (request.method === 'OPTIONS') return emptyResponse(204, cors);
  if (request.method !== 'POST') return jsonResponse({ error: 'Method not allowed' }, 405, cors);

  const webhookSecret = env.BREVO_WEBHOOK_SECRET || '';
  if (webhookSecret) {
    const reqUrl = new URL(request.url);
    const headerSig =
      request.headers.get('x-brevo-signature') ||
      request.headers.get('x-sib-signature') ||
      request.headers.get('x-webhook-secret') ||
      '';
    const queryToken = reqUrl.searchParams.get('token') || reqUrl.searchParams.get('secret') || '';

    if (!timingSafeEqualStr(headerSig, webhookSecret) && !timingSafeEqualStr(queryToken, webhookSecret)) {
      log.warn('Webhook signature mismatch');
      return jsonResponse({ error: 'Invalid signature' }, 403, cors);
    }
  }

  const ip = getClientIP(request);
  const rl = await firestoreRateLimitCheck(`webhook:${ip}`, 200, 60 * 1000, env);
  if (!rl.ok) return jsonResponse({ error: 'Rate limited' }, 429, cors);

  let payload;
  try {
    payload = await parseJsonBody(request);
  } catch {
    return jsonResponse({ error: 'Invalid JSON' }, 400, cors);
  }

  const appName = env.BREVO_SENDER_NAME || 'App';
  const TO_INBOX_MAP = {
    'support@tingletap.com': { ownerInbox: 'VyomAI', name: `VyomAI — ${appName}` },
    'admin@tingletap.com':   { ownerInbox: 'Blurry', name: `Blurry — ${appName}` },
  };

  const from      = payload.From || payload.from || {};
  const toList    = Array.isArray(payload.To) ? payload.To : (payload.to ? [payload.to] : []);
  const subject   = sanitizeString(payload.Subject || payload.subject || '(No Subject)', 500);
  const htmlBody  = sanitizeString(payload.RawHtmlBody || payload.html || '', 100000);
  const textBody  = sanitizeString(payload.RawTextBody || payload.plain || payload.text || '', 50000);
  const messageId = sanitizeString(payload.MessageId || '', 500);
  const inReplyTo = sanitizeString(payload.InReplyTo || '', 500);

  const fromEmail = from.Address || from.email || '';
  const fromName  = from.Name    || from.name  || fromEmail;

  let targetInbox = null;
  for (const toItem of toList) {
    const toAddr = (toItem.Address || toItem.email || '').toLowerCase().trim();
    if (TO_INBOX_MAP[toAddr]) {
      targetInbox = TO_INBOX_MAP[toAddr];
      break;
    }
  }

  if (!targetInbox) {
    log.warn('Webhook: no matching inbox for recipient', { toList });
    return jsonResponse({ ok: true, skipped: 'no matching inbox' }, 200, cors);
  }

  if (!fromEmail) {
    return jsonResponse({ ok: true, skipped: 'no sender' }, 200, cors);
  }

  const emailId = `wh_${Date.now()}_${Math.random().toString(36).slice(2, 9)}`;

  try {
    const saToken = await getServiceAccountToken(env);

    let parentThread = null;
    if (inReplyTo) {
      const parentDocs = await fsRunQuery({
        from: [{ collectionId: 'ownerEmails' }],
        where: {
          fieldFilter: {
            field: { fieldPath: 'messageId' },
            op: 'EQUAL',
            value: { stringValue: inReplyTo },
          },
        },
        limit: 1,
      }, saToken, env);
      if (parentDocs.length > 0) {
        parentThread = parentDocs[0].threadId || null;
      }
    }

    const attachments = Array.isArray(payload.Attachments)
      ? payload.Attachments.map(a => ({
          name: a.Name || a.name || 'attachment',
          contentType: a.ContentType || a.contentType || 'application/octet-stream',
          size: a.ContentLength || a.size || 0,
        }))
      : [];

    await fsSet(`ownerEmails/${emailId}`, {
      threadId: parentThread || emailId,
      ownerInbox: targetInbox.ownerInbox,
      folder: 'inbox',
      from: { name: fromName, email: fromEmail },
      to: toList.map(t => ({ name: t.Name || t.name || '', email: t.Address || t.email || '' })),
      replyTo: { email: fromEmail, name: fromName },
      subject,
      body: textBody || htmlBody.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim(),
      htmlBody: htmlBody || textBody.replace(/\n/g, '<br>'),
      read: false,
      starred: false,
      replied: false,
      forwarded: false,
      source: 'incoming_email',
      parentEmailId: null,
      createdAt: { __serverTimestamp: true },
      labels: [],
      messageId,
      attachments,
      hasAttachments: attachments.length > 0,
    }, saToken, env);

    log.info('Webhook email stored', {
      id: emailId,
      inbox: targetInbox.ownerInbox,
      from: fromEmail.replace(/(.{2}).+(@.+)/, '$1***$2'),
    });
    return jsonResponse({ ok: true, id: emailId }, 200, cors);
  } catch (err) {
    log.error('Webhook Firestore write failed', { message: err.message });
    return jsonResponse({ error: 'Storage failed' }, 500, cors);
  }
}
