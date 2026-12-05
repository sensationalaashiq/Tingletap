// Cloudflare Pages Function: /api/sendVerification
// Generates email verification link via Identity Toolkit Service Account REST API and sends branded email via Brevo.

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
  generateOobLink,
} from '../../cf-lib/firebaseWorkers.js';
import { buildVerifyHtml, sendViaBrevo } from '../../cf-lib/emailTemplates.js';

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
  const rl = await firestoreRateLimitCheck(`verify:${ip}`, 5, 60 * 60 * 1000, env);
  if (!rl.ok) {
    return jsonResponse(
      { error: 'Too many requests. Please try again later.' },
      429,
      cors,
      { 'Retry-After': String(rl.retryAfter) }
    );
  }

  const baseOrigin = (env.ALLOWED_ORIGIN || '').split(',')[0].trim() || new URL(request.url).origin;
  const appName = env.BREVO_SENDER_NAME || 'App';

  if (hasServiceAccount(env)) {
    try {
      const firebaseLink = await generateOobLink({
        requestType: 'VERIFY_EMAIL',
        email,
        continueUrl: `${baseOrigin}/verify-email`,
      }, env);

      let verifyUrl = firebaseLink;
      try {
        const parsed = new URL(firebaseLink);
        const oobCode = parsed.searchParams.get('oobCode');
        if (oobCode) {
          verifyUrl = `${baseOrigin}/verify-email?oobCode=${encodeURIComponent(oobCode)}`;
        }
      } catch {}

      const displayName = userName || email.split('@')[0];
      await sendViaBrevo({
        sender: { name: env.BREVO_SENDER_NAME || '', email: env.BREVO_SENDER_EMAIL || '' },
        to: [{ email }],
        subject: `Verify Your ${appName} Email Address`,
        htmlContent: buildVerifyHtml(appName, displayName, email, verifyUrl),
        textContent: `Hi ${displayName},\n\nPlease verify your ${appName} email:\n${verifyUrl}\n\nExpires in 24 hours. If you didn't create a ${appName} account, ignore this email.\n\n${appName} Team\n${env.BREVO_SENDER_EMAIL || ''}`,
        tags: ['email-verification'],
      }, env);

      return jsonResponse({ ok: true }, 200, cors);
    } catch (err) {
      console.warn('[sendVerification] Admin/Brevo path failed, falling back to Firebase REST:', err.message);
    }
  }

  const idToken = String(body.idToken || '').trim();
  const webApiKey = env.FIREBASE_WEB_API_KEY || env.VITE_FIREBASE_API_KEY;
  if (!idToken || !webApiKey) {
    return jsonResponse({ error: 'Could not send verification email' }, 500, cors);
  }

  try {
    const fbRes = await fetch(
      `https://identitytoolkit.googleapis.com/v1/accounts:sendOobCode?key=${encodeURIComponent(webApiKey)}`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ requestType: 'VERIFY_EMAIL', idToken }),
        signal: AbortSignal.timeout(8000),
      }
    );
    const fbData = await fbRes.json().catch(() => ({}));
    if (fbRes.ok) {
      return jsonResponse({ ok: true, fallback: true }, 200, cors);
    }
    return jsonResponse({ error: `Verification email failed: ${fbData.error?.message || 'Unknown error'}` }, 502, cors);
  } catch {
    return jsonResponse({ error: 'Could not send verification email' }, 500, cors);
  }
}
