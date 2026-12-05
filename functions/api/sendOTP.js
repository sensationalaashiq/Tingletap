// Cloudflare Pages Function: /api/sendOTP
// Sends 6-digit OTP email via Brevo with Firestore-backed rate limiting.

import {
  buildCorsHeaders,
  emptyResponse,
  getClientIP,
  jsonResponse,
  parseJsonBody,
  validateEmail,
} from '../../cf-lib/http.js';
import { firestoreRateLimitCheck } from '../../cf-lib/firebaseWorkers.js';
import { buildOTPHtml, sendViaBrevo } from '../../cf-lib/emailTemplates.js';

export async function onRequest(context) {
  const { request, env } = context;
  const cors = buildCorsHeaders(request, env, { methods: 'POST, OPTIONS', headers: 'Content-Type' });

  if (request.method === 'OPTIONS') return emptyResponse(204, cors);
  if (request.method !== 'POST') return jsonResponse({ error: 'Method not allowed' }, 405, cors);

  let body;
  try {
    body = await parseJsonBody(request);
  } catch {
    return jsonResponse({ error: 'Invalid JSON' }, 400, cors);
  }

  const email    = String(body.email || '').trim().slice(0, 254);
  const otp      = String(body.otp || '').trim().slice(0, 10);
  const userName = String(body.userName || '').trim().slice(0, 100);

  if (!validateEmail(email)) {
    return jsonResponse({ error: 'Valid email required' }, 400, cors);
  }
  if (!otp || !/^\d{6}$/.test(otp)) {
    return jsonResponse({ error: '6-digit OTP required' }, 400, cors);
  }

  const ip = getClientIP(request);
  const rl = await firestoreRateLimitCheck(`otp:${ip}`, 5, 10 * 60 * 1000, env);
  if (!rl.ok) {
    return jsonResponse(
      { error: 'Too many requests. Please wait a few minutes.' },
      429,
      cors,
      { 'Retry-After': String(rl.retryAfter) }
    );
  }

  const appName = env.BREVO_SENDER_NAME || 'App';
  const displayName = userName || email.split('@')[0];

  try {
    await sendViaBrevo({
      sender: { name: env.BREVO_SENDER_NAME || '', email: env.BREVO_SENDER_EMAIL || '' },
      to: [{ email }],
      subject: `${otp} — Your ${appName} Verification Code`,
      htmlContent: buildOTPHtml(appName, displayName, otp),
      textContent: `Hi ${displayName},\n\nYour ${appName} verification code is: ${otp}\n\nExpires in 10 minutes. If you did not request this, ignore this email.\n\nDeveloped by Adrashtra · Loved by India\n© 2026 ${appName}™ · India's Premium Chat Community`,
      tags: ['otp-verification'],
    }, env);
    return jsonResponse({ ok: true }, 200, cors);
  } catch (err) {
    console.error('[sendOTP] Brevo error:', err.message);
    return jsonResponse({ error: `Failed to send email: ${err.message}` }, 502, cors);
  }
}
