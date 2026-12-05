// Cloudflare Pages Function: /api/generateSignedMediaUrl
// Owner/Admin only: generates a short-lived (5-min) presigned GET URL for badge verification media in R2.

import { buildCorsHeaders, emptyResponse, extractBearerToken, jsonResponse, parseJsonBody } from '../../cf-lib/http.js';
import { verifyToken } from '../../cf-lib/firebaseWorkers.js';
import { createPresignedGetUrl } from '../../cf-lib/r2Workers.js';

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

  const { key } = body;
  if (!key || typeof key !== 'string' || key.includes('..') || (!key.startsWith('badge/') && !key.startsWith('verifications/'))) {
    return jsonResponse({ error: 'Invalid or missing key' }, 400, cors);
  }

  const user = await verifyToken(token, ['owner', 'admin'], env);
  if (!user.ok) return jsonResponse({ error: user.err }, 403, cors);

  try {
    const signedUrl = await createPresignedGetUrl(key, 300, env);
    return jsonResponse({ signedUrl, expiresIn: 300, generatedAt: new Date().toISOString() }, 200, cors);
  } catch (e) {
    console.error('[generateSignedMediaUrl] R2 error:', e.message);
    return jsonResponse({ error: 'Storage service unavailable. Ensure R2 credentials are configured.' }, 503, cors);
  }
}
