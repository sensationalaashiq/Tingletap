// Cloudflare Pages Function: /api/uploadBadgeMedia
// Uploads base64-encoded badge verification media to PRIVATE R2 bucket.

import { buildCorsHeaders, emptyResponse, extractBearerToken, jsonResponse, parseJsonBody } from '../../cf-lib/http.js';
import { verifyToken } from '../../cf-lib/firebaseWorkers.js';
import { putPrivateObject } from '../../cf-lib/r2Workers.js';
import { verifyFileSignature } from '../../cf-lib/fileSignature.js';
import { base64ToBytes } from '../../cf-lib/cryptoWorkers.js';

const ALLOWED_MIME = {
  video: ['video/webm', 'video/mp4', 'video/quicktime', 'video/ogg'],
  audio: ['audio/webm', 'audio/mp4', 'audio/ogg', 'audio/mpeg', 'audio/wav'],
};

const MAX_BYTES = {
  video: 4.5 * 1024 * 1024,
  audio: 2   * 1024 * 1024,
};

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

  const { mediaType, data: base64Data } = body;
  const contentType = String(body.contentType || '').split(';')[0].trim().toLowerCase();

  if (!mediaType || !['video', 'audio'].includes(mediaType)) {
    return jsonResponse({ error: 'mediaType must be "video" or "audio"' }, 400, cors);
  }
  if (!contentType || !(ALLOWED_MIME[mediaType] || []).includes(contentType)) {
    return jsonResponse({ error: `Unsupported contentType "${contentType}" for ${mediaType}` }, 400, cors);
  }
  if (!base64Data || typeof base64Data !== 'string') {
    return jsonResponse({ error: 'Missing or invalid file data' }, 400, cors);
  }

  const user = await verifyToken(token, null, env);
  if (!user.ok) return jsonResponse({ error: user.err }, 401, cors);
  if (user.role === 'guest') return jsonResponse({ error: 'Registered accounts only' }, 403, cors);

  let bytes;
  try {
    bytes = base64ToBytes(base64Data);
  } catch {
    return jsonResponse({ error: 'Invalid base64 data' }, 400, cors);
  }

  if (bytes.length > MAX_BYTES[mediaType]) {
    const mb = (MAX_BYTES[mediaType] / 1024 / 1024).toFixed(1);
    return jsonResponse({ error: `File too large for proxy upload (max ${mb} MB). Reduce recording length or quality.` }, 413, cors);
  }

  if (!verifyFileSignature(bytes, contentType)) {
    return jsonResponse({ error: `File content does not match declared type "${contentType}"` }, 400, cors);
  }

  const ext = contentType.includes('mp4') ? 'mp4'
            : contentType.includes('ogg') ? 'ogg'
            : contentType.includes('wav') ? 'wav'
            : 'webm';
  const key = `badge/${user.uid}/${mediaType}-${crypto.randomUUID()}.${ext}`;

  try {
    await putPrivateObject(key, bytes, contentType, env);
  } catch (e) {
    console.error('[uploadBadgeMedia] R2 upload failed:', e.message);
    return jsonResponse({ error: 'Storage upload failed. Please try again.' }, 503, cors);
  }

  return jsonResponse({ key, contentType }, 200, cors);
}
