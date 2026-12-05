// Cloudflare Pages Function: /api/getPrivateUploadUrl
// Generates a presigned PUT URL for private-chat media directly to the PRIVATE R2 bucket.

import { buildCorsHeaders, emptyResponse, extractBearerToken, getClientIP, jsonResponse, parseJsonBody } from '../../cf-lib/http.js';
import { verifyToken, firestoreRateLimitCheck } from '../../cf-lib/firebaseWorkers.js';
import { createPresignedPutUrl } from '../../cf-lib/r2Workers.js';

const UPLOAD_CONFIGS = {
  'private-chat-image': {
    prefix: 'private-chat/images',
    maxMB: 10,
    allowedTypes: ['image/jpeg', 'image/jpg', 'image/png', 'image/webp', 'image/gif'],
    extMap: { jpeg: 'jpg', jpg: 'jpg', png: 'png', webp: 'webp', gif: 'gif' },
    defaultExt: 'jpg',
    requiresRoomId: true,
  },
  'private-chat-audio': {
    prefix: 'private-chat/audio',
    maxMB: 15,
    allowedTypes: [
      'audio/webm', 'audio/ogg', 'audio/mp4', 'audio/x-m4a',
      'audio/mpeg', 'audio/mp3', 'audio/wav', 'audio/x-wav',
      'audio/aac', 'audio/flac', 'audio/opus',
    ],
    extMap: {
      webm: 'webm', ogg: 'ogg', mp4: 'm4a', 'x-m4a': 'm4a',
      mpeg: 'mp3', mp3: 'mp3', wav: 'wav', 'x-wav': 'wav',
      aac: 'aac', flac: 'flac', opus: 'opus',
    },
    defaultExt: 'webm',
    requiresRoomId: true,
  },
};

function sanitiseRoomId(id) {
  return String(id || '').replace(/[^a-zA-Z0-9_\-]/g, '').slice(0, 128);
}

export async function onRequest(context) {
  const { request, env } = context;
  const cors = buildCorsHeaders(request, env, { methods: 'POST, OPTIONS' });

  if (request.method === 'OPTIONS') return emptyResponse(204, cors);
  if (request.method !== 'POST') return jsonResponse({ error: 'Method not allowed' }, 405, cors);

  const ip = getClientIP(request);
  const rl = await firestoreRateLimitCheck(`priv-upload-url:${ip}`, 30, 60 * 60 * 1000, env);
  if (!rl.ok) return jsonResponse({ error: `Rate limited. Retry in ${rl.retryAfter}s.` }, 429, cors);

  const token = extractBearerToken(request);
  if (!token) return jsonResponse({ error: 'Authorization required' }, 401, cors);

  const user = await verifyToken(token, null, env);
  if (!user.ok) return jsonResponse({ error: user.err }, 401, cors);
  if (user.role === 'guest') return jsonResponse({ error: 'Registered accounts only' }, 403, cors);

  let body;
  try {
    body = await parseJsonBody(request);
  } catch {
    return jsonResponse({ error: 'Invalid JSON' }, 400, cors);
  }

  const { uploadType, contentType: rawContentType, fileSize, roomId: rawRoomId } = body;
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

  if (config.requiresRoomId) {
    const roomId = sanitiseRoomId(rawRoomId);
    if (!roomId) return jsonResponse({ error: 'roomId (conversationId) is required for private-chat uploads' }, 400, cors);

    const isParticipant = roomId.startsWith(user.uid + '_') || roomId.endsWith('_' + user.uid);
    if (!isParticipant) {
      return jsonResponse({ error: 'You are not a participant in this conversation' }, 403, cors);
    }

    const uuid = crypto.randomUUID();
    const mimeSubtype = contentType.split('/')[1] || '';
    const ext = config.extMap[mimeSubtype] || config.defaultExt;
    const key = `${config.prefix}/${roomId}/${uuid}.${ext}`;
    const serveUrl = `/api/serveMedia?key=${encodeURIComponent(key)}`;

    try {
      const uploadUrl = await createPresignedPutUrl(key, contentType, 600, env);
      return jsonResponse({ uploadUrl, key, serveUrl, contentType, expiresIn: 600 }, 200, cors);
    } catch (e) {
      console.error('[getPrivateUploadUrl] R2 error:', e.message);
      return jsonResponse({ error: 'Storage service unavailable. Check R2_PRIVATE_BUCKET configuration.' }, 503, cors);
    }
  }

  return jsonResponse({ error: 'Internal configuration error' }, 500, cors);
}
