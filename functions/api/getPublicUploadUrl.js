// Cloudflare Pages Function: /api/getPublicUploadUrl
// Generates a presigned PUT URL targeting the PUBLIC R2 bucket.

import { buildCorsHeaders, emptyResponse, extractBearerToken, getClientIP, jsonResponse, parseJsonBody } from '../../cf-lib/http.js';
import { verifyToken, verifyFirebaseIdToken, firestoreRateLimitCheck } from '../../cf-lib/firebaseWorkers.js';
import { createPublicPresignedPutUrl, getPublicMediaUrl } from '../../cf-lib/r2Workers.js';

const UPLOAD_CONFIGS = {
  profile:          { prefix: 'profile',        maxMB: 5,  allowedTypes: ['image/jpeg', 'image/png', 'image/webp', 'image/gif'] },
  cover:            { prefix: 'cover',          maxMB: 5,  allowedTypes: ['image/jpeg', 'image/png', 'image/webp'] },
  'chat-image':     { prefix: 'chat-images',    maxMB: 10, allowedTypes: ['image/jpeg', 'image/png', 'image/webp', 'image/gif'] },
  'homepage-audio': { prefix: 'homepage/audio', maxMB: 20, allowedTypes: ['audio/mpeg', 'audio/mp3', 'audio/ogg', 'audio/wav', 'audio/x-wav', 'audio/wave', 'audio/mp4', 'audio/m4a', 'audio/x-m4a', 'audio/aac', 'audio/flac', 'audio/opus', 'audio/webm'] },
};

export async function onRequest(context) {
  const { request, env } = context;
  const cors = buildCorsHeaders(request, env, { methods: 'POST, OPTIONS' });

  if (request.method === 'OPTIONS') return emptyResponse(204, cors);
  if (request.method !== 'POST') return jsonResponse({ error: 'Method not allowed' }, 405, cors);

  const ip = getClientIP(request);
  const rl = await firestoreRateLimitCheck(`pub-upload-url:${ip}`, 20, 60 * 60 * 1000, env);
  if (!rl.ok) {
    return jsonResponse({ error: `Rate limited. Retry in ${rl.retryAfter}s.` }, 429, cors);
  }

  const token = extractBearerToken(request);
  if (!token) return jsonResponse({ error: 'Authorization required' }, 401, cors);

  const user = await verifyToken(token, null, env);
  let resolvedUid = user?.uid || '';
  if (!user.ok) {
    const isNewUserRace = user.err && /Firestore error 4/.test(user.err);
    if (!isNewUserRace) {
      return jsonResponse({ error: user.err }, 401, cors);
    }
    try {
      const payload = await verifyFirebaseIdToken(token, env);
      if (payload?.firebase?.sign_in_provider === 'anonymous') {
        return jsonResponse({ error: 'Registered accounts only' }, 403, cors);
      }
      resolvedUid = payload.uid;
    } catch {
      return jsonResponse({ error: 'Authentication failed' }, 401, cors);
    }
  } else if (user.role === 'guest') {
    return jsonResponse({ error: 'Registered accounts only' }, 403, cors);
  }

  let body;
  try {
    body = await parseJsonBody(request);
  } catch {
    return jsonResponse({ error: 'Invalid JSON' }, 400, cors);
  }

  const { uploadType, contentType: rawContentType, fileSize } = body;
  const contentType = (rawContentType || '').split(';')[0].trim().toLowerCase();

  const config = UPLOAD_CONFIGS[uploadType];
  if (!config) {
    return jsonResponse({ error: `Invalid uploadType. Must be one of: ${Object.keys(UPLOAD_CONFIGS).join(', ')}` }, 400, cors);
  }

  if (!contentType || !config.allowedTypes.includes(contentType)) {
    return jsonResponse({ error: `Invalid contentType "${contentType}" for uploadType "${uploadType}"` }, 400, cors);
  }

  const maxBytes = config.maxMB * 1024 * 1024;
  if (!fileSize || typeof fileSize !== 'number' || fileSize <= 0) {
    return jsonResponse({ error: 'fileSize (bytes) is required' }, 400, cors);
  }
  if (fileSize > maxBytes) {
    return jsonResponse({ error: `File too large. Max ${config.maxMB} MB for ${uploadType}.` }, 413, cors);
  }

  const uuid = crypto.randomUUID();
  const ext = contentType.includes('png')  ? 'png'
            : contentType.includes('gif')  ? 'gif'
            : contentType.includes('webp') ? 'webp'
            : contentType.includes('mp3') || contentType.includes('mpeg') ? 'mp3'
            : contentType.includes('ogg') || contentType.includes('opus') ? 'ogg'
            : contentType.includes('wav')  ? 'wav'
            : contentType.includes('mp4') || contentType.includes('m4a') ? 'm4a'
            : contentType.includes('aac')  ? 'aac'
            : contentType.includes('flac') ? 'flac'
            : contentType.includes('webm') ? 'webm'
            : contentType.includes('jpeg') || contentType.includes('jpg') ? 'jpg'
            : 'bin';

  const key = `${config.prefix}/${resolvedUid}/${uuid}.${ext}`;

  try {
    const uploadUrl = await createPublicPresignedPutUrl(key, contentType, 600, env);
    const publicUrl = getPublicMediaUrl(key, env);
    return jsonResponse({ uploadUrl, key, publicUrl, contentType, expiresIn: 600 }, 200, cors);
  } catch (e) {
    console.error('[getPublicUploadUrl] R2 error:', e.message);
    return jsonResponse({ error: 'Storage service unavailable. Check R2_PUBLIC_BUCKET and R2_PUBLIC_BUCKET_URL env vars.' }, 503, cors);
  }
}
