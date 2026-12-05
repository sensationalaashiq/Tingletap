// Cloudflare Pages Function: /api/check-config
// Owner-only diagnostic endpoint checking env vars, R2 bindings/S3 connectivity, Brevo API, Firebase Service Account, and optional email/Firestore write tests.

import { buildCorsHeaders, emptyResponse, extractBearerToken, jsonResponse } from '../../cf-lib/http.js';
import {
  verifyToken,
  hasServiceAccount,
  getServiceAccountToken,
  fsSet,
  getProjectId,
} from '../../cf-lib/firebaseWorkers.js';
import {
  getPublicBucketName,
  getPrivateBucketName,
  putObject,
  deleteObjects,
} from '../../cf-lib/r2Workers.js';
import { sendViaBrevo } from '../../cf-lib/emailTemplates.js';

export async function onRequest(context) {
  const { request, env } = context;
  const cors = buildCorsHeaders(request, env, { methods: 'GET, POST, OPTIONS' });

  if (request.method === 'OPTIONS') return emptyResponse(204, cors);
  if (request.method !== 'GET' && request.method !== 'POST') {
    return jsonResponse({ error: 'Method not allowed' }, 405, cors);
  }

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
  const url = new URL(request.url);
  const testEmail = url.searchParams.get('testEmail') || null;
  const firestoreTest = url.searchParams.get('firestoreTest') === '1';

  const results = {};
  const errors = [];

  // 1. R2 env & bindings
  let r2PublicBucket = null;
  let r2PrivateBucket = null;
  try { r2PublicBucket = getPublicBucketName(env); } catch {}
  try { r2PrivateBucket = getPrivateBucketName(env); } catch {}

  const r2AccountId = env.R2_ACCOUNT_ID || null;
  const r2AccessKey = env.R2_ACCESS_KEY_ID || null;
  const r2SecretKey = env.R2_SECRET_ACCESS_KEY || null;
  const r2PublicUrl = env.R2_PUBLIC_BUCKET_URL || null;
  const hasPublicBinding = Boolean(env.R2_PUBLIC || env.R2_Public_Bucket);
  const hasPrivateBinding = Boolean(env.R2_PRIVATE || env.R2_Private_Bucket);

  results.r2_env = {
    R2_ACCOUNT_ID:        r2AccountId ? 'SET ✅' : 'MISSING ❌',
    R2_ACCESS_KEY_ID:     r2AccessKey ? 'SET ✅' : 'MISSING ❌',
    R2_SECRET_ACCESS_KEY: r2SecretKey ? 'SET ✅' : 'MISSING ❌',
    R2_PUBLIC_BUCKET:     r2PublicBucket ? 'SET ✅' : (hasPublicBinding ? 'BINDING ONLY ✅' : 'MISSING ❌ (set R2_PUBLIC_BUCKET in Cloudflare)'),
    R2_PRIVATE_BUCKET:    r2PrivateBucket ? 'SET ✅' : (hasPrivateBinding ? 'BINDING ONLY ✅' : 'MISSING ❌ (set R2_PRIVATE_BUCKET in Cloudflare)'),
    R2_PUBLIC_BUCKET_URL: r2PublicUrl ? 'SET ✅' : 'MISSING ❌ (public assets fall back to /api/serveMedia)',
    R2_NATIVE_BINDINGS:   `public=${hasPublicBinding ? 'YES' : 'NO'}, private=${hasPrivateBinding ? 'YES' : 'NO'}`,
  };

  // 2. R2 write+delete connectivity test
  const canTestPublic = hasPublicBinding || (r2AccountId && r2AccessKey && r2SecretKey && r2PublicBucket);
  const canTestPrivate = hasPrivateBinding || (r2AccountId && r2AccessKey && r2SecretKey && r2PrivateBucket);

  if (canTestPublic || canTestPrivate) {
    const testKey = `_diag_test_${Date.now()}.txt`;
    const testBytes = new TextEncoder().encode('tingletap-diag-ok');
    const bucketTests = {};

    async function testBucket(type, canTest) {
      if (!canTest) return 'SKIPPED — not configured ❌';
      try {
        await putObject(type, testKey, testBytes, 'text/plain', null, env);
        await deleteObjects([testKey], env).catch(() => {});
        return 'WRITE OK ✅';
      } catch (e) {
        const msg = e?.message || String(e);
        errors.push(`R2 ${type} bucket write failed: ${msg}`);
        return `WRITE FAILED ❌: ${msg}`;
      }
    }

    bucketTests.public_bucket = await testBucket('public', canTestPublic);
    bucketTests.private_bucket = await testBucket('private', canTestPrivate);
    results.r2_buckets = bucketTests;
  } else {
    results.r2_buckets = 'SKIPPED — R2 credentials & bindings incomplete ❌';
    errors.push('R2 credentials/bindings missing');
  }

  // 3. Env summary
  const brevoKey = env.BREVO_API_KEY;
  results.env = {
    BREVO_API_KEY:         brevoKey ? 'SET' : 'MISSING ❌',
    FIREBASE_PROJECT_ID:   getProjectId(env) ? 'SET' : 'MISSING ❌',
    FIREBASE_CLIENT_EMAIL: env.FIREBASE_CLIENT_EMAIL ? 'SET' : 'MISSING ❌',
    FIREBASE_PRIVATE_KEY:  env.FIREBASE_PRIVATE_KEY ? `SET (length: ${env.FIREBASE_PRIVATE_KEY.length})` : 'MISSING ❌',
  };
  if (!brevoKey) errors.push('BREVO_API_KEY missing');

  // 4. Brevo API checks
  if (brevoKey) {
    try {
      const r = await fetch('https://api.brevo.com/v3/account', {
        headers: { 'api-key': brevoKey, accept: 'application/json' },
        signal: AbortSignal.timeout(8000),
      });
      if (r.ok) {
        const d = await r.json();
        results.brevo_account = {
          status: 'Connected',
          plan: d.plan?.[0]?.type || 'unknown',
          credits: d.plan?.[0]?.credits ?? '?',
          email: d.email || '?',
        };
      } else {
        const e = await r.json().catch(() => ({}));
        results.brevo_account = { status: `API error ${r.status}`, detail: e };
        errors.push(`Brevo account ping failed: ${r.status} — ${e.message || JSON.stringify(e)}`);
      }
    } catch (e) {
      results.brevo_account = { status: 'Network error', detail: e.message };
      errors.push(`Brevo ping network error: ${e.message}`);
    }

    try {
      const r = await fetch('https://api.brevo.com/v3/senders', {
        headers: { 'api-key': brevoKey, accept: 'application/json' },
        signal: AbortSignal.timeout(8000),
      });
      if (r.ok) {
        const d = await r.json();
        results.verified_senders = (d.senders || []).map(s => ({
          email: s.email,
          name: s.fromName,
          active: s.active,
        }));
        const activeEmails = results.verified_senders.filter(s => s.active).map(s => s.email);
        const senderEmail = env.BREVO_SENDER_EMAIL || '';
        if (senderEmail && !activeEmails.includes(senderEmail)) {
          errors.push(`${senderEmail} is NOT in active senders — emails will be rejected by Brevo`);
        }
      } else {
        const e = await r.json().catch(() => ({}));
        results.verified_senders = `Error: ${r.status}`;
        errors.push(`Could not fetch senders: ${e.message || r.status}`);
      }
    } catch (e) {
      results.verified_senders = `Network error: ${e.message}`;
    }

    try {
      const r = await fetch('https://api.brevo.com/v3/senders/domains', {
        headers: { 'api-key': brevoKey, accept: 'application/json' },
        signal: AbortSignal.timeout(8000),
      });
      if (r.ok) {
        const d = await r.json();
        results.authenticated_domains = (d.domains || []).map(dm => ({
          domain: dm.domain_name,
          authenticated: dm.authenticated,
          dkim_record: dm.dkim_record || null,
          spf_record: dm.spf_record || null,
        }));
      } else {
        results.authenticated_domains = `Error: ${r.status}`;
      }
    } catch (e) {
      results.authenticated_domains = `Network error: ${e.message}`;
    }
  }

  // 5. Firebase Service Account OAuth check
  let saToken = null;
  if (hasServiceAccount(env)) {
    try {
      saToken = await getServiceAccountToken(env);
      results.firebase_service_account = 'Initialized OK';
    } catch (e) {
      results.firebase_service_account = `FAILED: ${e.message}`;
      errors.push(`Firebase Service Account: ${e.message}`);
    }
  } else {
    results.firebase_service_account = 'FAILED: Missing FIREBASE_PROJECT_ID / FIREBASE_CLIENT_EMAIL / FIREBASE_PRIVATE_KEY';
    errors.push('Firebase Service Account credentials missing');
  }

  // 6. Optional Firestore write test
  if (firestoreTest && saToken) {
    try {
      await fsSet('_diagnostics/email_test', { testedAt: new Date().toISOString(), ok: true }, saToken, env);
      results.firestore_write = 'OK — wrote to _diagnostics/email_test';
    } catch (e) {
      results.firestore_write = `FAILED: ${e.message}`;
      errors.push(`Firestore write: ${e.message}`);
    }
  }

  // 7. Optional test email
  if (testEmail && brevoKey) {
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(testEmail)) {
      results.test_email = 'Invalid testEmail address';
    } else {
      try {
        const d = await sendViaBrevo({
          to: [{ email: testEmail }],
          subject: `[${appName}] Email Config Test`,
          htmlContent: `<h2 style="color:#7c3aed">${appName} Email Working!</h2><p>If you see this, Brevo + configured sender is working correctly on Cloudflare.</p>`,
          textContent: `${appName} Email Working! Brevo + configured sender is working correctly.`,
          tags: ['config-diag'],
        }, env);
        results.test_email = { status: 'SENT OK', messageId: d.messageId || 'n/a', to: testEmail };
      } catch (e) {
        results.test_email = {
          status: 'FAILED',
          httpStatus: e.httpStatus || 500,
          fullError: e.brevoData || e.message,
        };
        errors.push(`Test email FAILED: ${e.message}`);
      }
    }
  } else if (testEmail && !brevoKey) {
    results.test_email = 'Skipped — BREVO_API_KEY missing';
  } else {
    results.test_email = 'Not requested — add ?testEmail=you@gmail.com to URL to send a test';
  }

  return jsonResponse({
    status: errors.length === 0 ? 'ALL OK' : 'ISSUES FOUND',
    errors,
    results,
  }, errors.length === 0 ? 200 : 500, cors);
}
