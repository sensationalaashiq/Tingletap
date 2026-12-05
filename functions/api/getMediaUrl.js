// Cloudflare Pages Function: /api/getMediaUrl
// Generate a short-lived presigned GET URL for private R2 media.

import { buildCorsHeaders, emptyResponse, extractBearerToken, jsonResponse, parseJsonBody } from '../../cf-lib/http.js';
import { verifyToken } from '../../cf-lib/firebaseWorkers.js';
import { createPresignedGetUrl } from '../../cf-lib/r2Workers.js';

function checkAccess(key, callerRole) {
  const isStaff = callerRole === 'owner' || callerRole === 'admin';

  if (
    key.startsWith('verifications/') ||
    key.startsWith('rj-verifications/') ||
    key.startsWith('badge/') ||
    key.startsWith('rj/')
  ) {
    if (!isStaff) return { allowed: false, reason: 'Owner or admin required for verification media' };
    return { allowed: true };
  }

  if (key.startsWith('private-chat/')) {
    return { allowed: true };
  }

  const legacyPrefixes = ['profiles/', 'covers/', 'chat-images/', 'chat-audio/', 'homepage-audio/'];
  if (legacyPrefixes.some(p => key.startsWith(p))) {
    return { allowed: true };
  }

  if (key.startsWith('profile/') || key.startsWith('cover/') || key.startsWith('homepage/')) {
    return { allowed: false, reason: 'Public media does not require a signed URL — use the permanent R2 public URL directly.' };
  }

  return { allowed: false, reason: 'Key prefix not recognised' };
}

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

  const { key, expiresIn = 3600 } = body;
  if (!key || typeof key !== 'string' || key.length > 512) {
    return jsonResponse({ error: 'Invalid or missing key' }, 400, cors);
  }
  if (key.includes('..') || key.startsWith('/')) {
    return jsonResponse({ error: 'Invalid key format' }, 400, cors);
  }

  const user = await verifyToken(token, null, env);
  if (!user.ok) return jsonResponse({ error: user.err }, 401, cors);
  if (user.role === 'guest') return jsonResponse({ error: 'Registered accounts only' }, 403, cors);

  const { allowed, reason } = checkAccess(key, user.role);
  if (!allowed) return jsonResponse({ error: reason || 'Access denied' }, 403, cors);

  const isStaff = user.role === 'owner' || user.role === 'admin';
  const maxExpiry = isStaff ? 86400 : 3600;
  const clampedExpiry = Math.min(maxExpiry, Math.max(60, Number(expiresIn) || 3600));

  try {
    const signedUrl = await createPresignedGetUrl(key, clampedExpiry, env);
    return jsonResponse({ signedUrl, expiresIn: clampedExpiry, key }, 200, cors);
  } catch (e) {
    console.error('[getMediaUrl] R2 error:', e.message);
    return jsonResponse({ error: 'Storage service unavailable' }, 503, cors);
  }
}
