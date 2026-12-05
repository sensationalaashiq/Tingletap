// Cloudflare Pages Function: /api/email-test
// Owner-only direct Brevo email test endpoint.

import { buildCorsHeaders, emptyResponse, extractBearerToken, jsonResponse } from '../../cf-lib/http.js';
import { verifyToken } from '../../cf-lib/firebaseWorkers.js';
import { sendViaBrevo } from '../../cf-lib/emailTemplates.js';

export async function onRequest(context) {
  const { request, env } = context;
  const cors = buildCorsHeaders(request, env, { methods: 'GET, OPTIONS' });

  if (request.method === 'OPTIONS') return emptyResponse(204, cors);

  const token = extractBearerToken(request);
  if (!token) {
    return jsonResponse({ error: 'Unauthorized — Bearer token required' }, 401, cors);
  }

  try {
    const auth = await verifyToken(token, ['owner'], env);
    if (!auth.ok) {
      return jsonResponse({ error: 'Forbidden — owner role required', detail: auth.err }, 403, cors);
    }
  } catch (e) {
    return jsonResponse({ error: 'Auth check failed', detail: e.message }, 500, cors);
  }

  const appName = env.BREVO_SENDER_NAME || 'App';
  const to = new URL(request.url).searchParams.get('to');
  if (!env.BREVO_API_KEY) return jsonResponse({ error: 'BREVO_API_KEY not set' }, 500, cors);
  if (!to) return jsonResponse({ error: 'Add ?to=your@email.com in URL' }, 400, cors);

  try {
    const data = await sendViaBrevo({
      sender: { name: env.BREVO_SENDER_NAME || '', email: env.BREVO_SENDER_EMAIL || '' },
      to: [{ email: to }],
      subject: `${appName} — Direct Email Test`,
      htmlContent: `<h2 style="color:#7c3aed">${appName} Email Test</h2><p>Agar yeh email aayi hai toh Brevo working hai!</p><p>Sent from: ${env.BREVO_SENDER_EMAIL || 'configured sender'}</p>`,
      textContent: `${appName} email test working! Brevo is configured correctly.`,
      tags: ['email-test'],
    }, env);
    return jsonResponse({ success: true, messageId: data.messageId, sentTo: to }, 200, cors);
  } catch (err) {
    if (err.httpStatus) {
      return jsonResponse({
        success: false,
        brevoStatus: err.httpStatus,
        brevoCode: err.brevoData?.code,
        brevoMessage: err.brevoData?.message,
        fullResponse: err.brevoData,
      }, err.httpStatus, cors);
    }
    return jsonResponse({ success: false, networkError: err.message }, 500, cors);
  }
}
