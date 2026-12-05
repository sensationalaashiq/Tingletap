// Cloudflare Pages Function: /api/sendPasswordReset
// Generates Firebase password reset OOB link using Service Account Identity Toolkit REST API and sends branded email via Brevo.

import {
  buildCorsHeaders,
  emptyResponse,
  getClientIP,
  jsonResponse,
  parseJsonBody,
  validateEmail,
} from '../../cf-lib/http.js';
import {
  firestoreRateLimitCheck,
  hasServiceAccount,
  lookupUserByEmail,
  generateOobLink,
} from '../../cf-lib/firebaseWorkers.js';
import { buildResetHtml, sendViaBrevo } from '../../cf-lib/emailTemplates.js';

async function sendViaFirebaseRest(email, cors, env) {
  const apiKey = env.FIREBASE_WEB_API_KEY;
  if (!apiKey) {
    console.error('[sendPasswordReset] FIREBASE_WEB_API_KEY is not set — cannot use Firebase REST fallback');
    return jsonResponse(
      { error: 'Password reset service is misconfigured. Please contact support at support@tingletap.com' },
      500,
      cors
    );
  }
  try {
    const fbRes = await fetch(
      `https://identitytoolkit.googleapis.com/v1/accounts:sendOobCode?key=${encodeURIComponent(apiKey)}`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ requestType: 'PASSWORD_RESET', email }),
        signal: AbortSignal.timeout(8000),
      }
    );
    const fbData = await fbRes.json().catch(() => ({}));
    if (!fbRes.ok) {
      console.error('[sendPasswordReset] Firebase REST error:', fbData.error?.message);
      return jsonResponse({ error: 'Unable to send reset email. Please try again later.' }, 500, cors);
    }
    return jsonResponse({ ok: true }, 200, cors);
  } catch (err) {
    console.error('[sendPasswordReset] Firebase REST failed:', err.message);
    return jsonResponse({ error: 'Unable to send reset email. Please try again later.' }, 500, cors);
  }
}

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
  const userName = String(body.userName || '').trim().slice(0, 100);

  if (!validateEmail(email)) {
    return jsonResponse({ error: 'Valid email required' }, 400, cors);
  }

  const ip = getClientIP(request);
  const rl = await firestoreRateLimitCheck(`reset:${ip}`, 3, 5 * 60 * 1000, env);
  if (!rl.ok) {
    return jsonResponse(
      { error: 'Too many requests. Please wait a few minutes before trying again.' },
      429,
      cors,
      { 'Retry-After': String(rl.retryAfter) }
    );
  }

  if (!hasServiceAccount(env)) {
    console.error('[sendPasswordReset] Firebase Service Account unavailable, cannot safely verify email');
    return jsonResponse(
      { error: 'Password reset service is temporarily unavailable. Please try again in a few minutes or contact support at support@tingletap.com' },
      503,
      cors
    );
  }

  let userRecord = null;
  try {
    userRecord = await lookupUserByEmail(email, env);
  } catch (err) {
    console.error('[sendPasswordReset] lookupUserByEmail error:', err.message);
    return jsonResponse(
      { error: 'Unable to process your request right now. Please try again in a moment.' },
      503,
      cors
    );
  }

  if (!userRecord) {
    return jsonResponse(
      { error: 'No account found with this email. Please use your registered login email for password reset.' },
      404,
      cors
    );
  }

  let firebaseLink;
  try {
    firebaseLink = await generateOobLink({ requestType: 'PASSWORD_RESET', email }, env);
  } catch (err) {
    console.error('[sendPasswordReset] generateOobLink failed:', err.message);
    return sendViaFirebaseRest(email, cors, env);
  }

  const baseOrigin = (env.ALLOWED_ORIGIN || '').split(',')[0].trim() || new URL(request.url).origin;
  let resetUrl = firebaseLink;
  try {
    const parsed = new URL(firebaseLink);
    const oobCode = parsed.searchParams.get('oobCode');
    if (oobCode) {
      resetUrl = `${baseOrigin}/reset-password?oobCode=${encodeURIComponent(oobCode)}`;
    }
  } catch {}

  const appName = env.BREVO_SENDER_NAME || 'App';
  const displayName = userName || userRecord.displayName || email.split('@')[0];

  try {
    await sendViaBrevo({
      sender: { name: env.BREVO_SENDER_NAME || '', email: env.BREVO_SENDER_EMAIL || '' },
      to: [{ email }],
      subject: `Reset Your ${appName} Password`,
      htmlContent: buildResetHtml(appName, displayName, email, resetUrl),
      textContent: `Hi ${displayName},\n\nReset your ${appName} password:\n${resetUrl}\n\nThis link expires in 1 hour. If you did not request this, ignore this email.\n\n${appName} Team\n${env.BREVO_SENDER_EMAIL || ''}`,
      tags: ['password-reset'],
    }, env);
    return jsonResponse({ ok: true }, 200, cors);
  } catch (brevoErr) {
    console.warn('[sendPasswordReset] Brevo failed, trying Firebase REST:', brevoErr.message);
    return sendViaFirebaseRest(email, cors, env);
  }
}
