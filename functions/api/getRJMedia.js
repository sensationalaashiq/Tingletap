// Cloudflare Pages Function: /api/getRJMedia
// Owner/Admin only: verifies applicant ownership and streams RJ verification audio from R2.

import { buildCorsHeaders, emptyResponse, extractBearerToken, jsonResponse, parseJsonBody } from '../../cf-lib/http.js';
import { verifyToken, hasServiceAccount, getServiceAccountToken, fsGet } from '../../cf-lib/firebaseWorkers.js';
import { getObject } from '../../cf-lib/r2Workers.js';

export async function onRequest(context) {
  const { request, env } = context;
  const cors = buildCorsHeaders(request, env, { methods: 'POST, OPTIONS' });

  if (request.method === 'OPTIONS') return emptyResponse(204, cors);
  if (request.method !== 'POST') return jsonResponse({ error: 'Method not allowed' }, 405, cors);

  const token = extractBearerToken(request);
  if (!token) return jsonResponse({ error: 'Authorization required' }, 401, cors);

  let body;
  try {
    body = await parseJsonBody(request);
  } catch {
    return jsonResponse({ error: 'Invalid JSON' }, 400, cors);
  }

  const { key, applicantUid } = body;
  const isNewKey = key && typeof key === 'string' && key.startsWith('rj/') && !key.includes('..');
  const isLegacyKey = key && typeof key === 'string' && key.startsWith('rj-verifications/') && !key.includes('..');

  if (!isNewKey && !isLegacyKey) {
    return jsonResponse({ error: 'Invalid or missing key' }, 400, cors);
  }

  if (!applicantUid || typeof applicantUid !== 'string' || !applicantUid.trim() || applicantUid.includes('/') || applicantUid.includes('..')) {
    return jsonResponse({ error: 'applicantUid is required' }, 400, cors);
  }

  const user = await verifyToken(token, ['owner', 'admin'], env);
  if (!user.ok) return jsonResponse({ error: user.err }, 403, cors);

  if (!hasServiceAccount(env)) {
    return jsonResponse({ error: 'Server configuration error — media access unavailable.' }, 503, cors);
  }

  try {
    const saToken = await getServiceAccountToken(env);
    const appDoc = await fsGet(`rjApplications/${applicantUid.trim()}`, saToken, env);
    if (!appDoc) {
      return jsonResponse({ error: 'Application not found or media access denied.' }, 403, cors);
    }
    const allowedKeys = [appDoc.introKey, appDoc.songKey, appDoc.welcomeKey].filter(Boolean);
    if (!allowedKeys.includes(key)) {
      return jsonResponse({ error: 'Media key does not match this application.' }, 403, cors);
    }
  } catch (e) {
    console.error('[getRJMedia] Ownership check error:', e.message);
    return jsonResponse({ error: 'Media access check failed — try again.' }, 503, cors);
  }

  try {
    const obj = await getObject('private', key, env);
    if (!obj) return jsonResponse({ error: 'Media object not found.' }, 404, cors);

    return new Response(obj.body, {
      status: 200,
      headers: {
        ...cors,
        'Content-Type': obj.contentType || 'application/octet-stream',
        'Content-Disposition': 'inline',
        'Cache-Control': 'private, no-store',
        ...(obj.size !== null && obj.size !== undefined ? { 'Content-Length': String(obj.size) } : {}),
      },
    });
  } catch (e) {
    console.error('[getRJMedia] R2 error:', e.message, 'key:', key);
    return jsonResponse({ error: 'Storage service unavailable.' }, 503, cors);
  }
}
