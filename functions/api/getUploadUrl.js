// Cloudflare Pages Function: /api/getUploadUrl
// Returns a presigned PUT URL for uploading badge or RJ verification media directly to the PRIVATE R2 bucket.

import { buildCorsHeaders, emptyResponse, extractBearerToken, jsonResponse, parseJsonBody } from '../../cf-lib/http.js';
import { verifyToken } from '../../cf-lib/firebaseWorkers.js';
import { createPresignedPutUrl } from '../../cf-lib/r2Workers.js';

const ALLOWED_TYPES = {
  video: ['video/webm', 'video/mp4', 'video/quicktime'],
  audio: ['audio/webm', 'audio/mp4', 'audio/ogg', 'audio/mpeg', 'audio/wav'],
};

const ALLOWED_SECTIONS = ['intro', 'song', 'welcome'];

const MAX_SIZES = {
  video: 30 * 1024 * 1024,
  audio: 15 * 1024 * 1024,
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

  const prefix = body.prefix === 'rj' ? 'rj' : 'badge';
  const { mediaType, fileSize } = body;
  const rawContentType = body.contentType || '';
  const contentType = rawContentType.split(';')[0].trim().toLowerCase();

  if (prefix === 'rj') {
    const section = body.section || '';
    if (!ALLOWED_SECTIONS.includes(section)) {
      return jsonResponse({ error: `section must be one of: ${ALLOWED_SECTIONS.join(', ')}` }, 400, cors);
    }
    if (!contentType || !ALLOWED_TYPES.audio.includes(contentType)) {
      return jsonResponse({ error: `Invalid contentType for RJ audio: "${contentType}"` }, 400, cors);
    }
  } else {
    if (!mediaType || !['video', 'audio'].includes(mediaType)) {
      return jsonResponse({ error: 'mediaType must be "video" or "audio"' }, 400, cors);
    }
    if (!contentType || !ALLOWED_TYPES[mediaType].includes(contentType)) {
      return jsonResponse({ error: `Invalid contentType for ${mediaType}: "${contentType}" (raw: "${rawContentType}")` }, 400, cors);
    }
  }

  if (!fileSize || fileSize > MAX_SIZES[prefix === 'rj' ? 'audio' : mediaType]) {
    return jsonResponse({ error: 'File too large or fileSize missing' }, 413, cors);
  }

  const user = await verifyToken(token, null, env);
  if (!user.ok) return jsonResponse({ error: user.err }, 401, cors);
  if (user.role === 'guest') return jsonResponse({ error: 'Registered accounts only' }, 403, cors);

  const uuid = crypto.randomUUID();
  const ext = contentType.includes('mp4') ? 'mp4'
            : contentType.includes('ogg') ? 'ogg'
            : contentType.includes('wav') ? 'wav'
            : 'webm';

  const key = prefix === 'rj'
    ? `rj/${user.uid}/${body.section}-${uuid}.${ext}`
    : `badge/${user.uid}/${mediaType}-${uuid}.${ext}`;

  try {
    const uploadUrl = await createPresignedPutUrl(key, contentType, 600, env);
    return jsonResponse({ uploadUrl, key, contentType, expiresIn: 600 }, 200, cors);
  } catch (e) {
    console.error('[getUploadUrl] R2 error:', e.message);
    return jsonResponse({ error: 'Storage service unavailable. Ensure R2 credentials are configured.' }, 503, cors);
  }
}
