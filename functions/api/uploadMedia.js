// Cloudflare Pages Function: /api/uploadMedia
// Generic media upload proxy -> Cloudflare R2 (dual public/private bucket routing).

import { buildCorsHeaders, emptyResponse, extractBearerToken, jsonResponse, parseJsonBody } from '../../cf-lib/http.js';
import { verifyToken, verifyFirebaseIdToken } from '../../cf-lib/firebaseWorkers.js';
import { putObject, getPublicMediaUrl } from '../../cf-lib/r2Workers.js';
import { verifyFileSignature, normalizeMediaContentType } from '../../cf-lib/fileSignature.js';
import { base64ToBytes } from '../../cf-lib/cryptoWorkers.js';

const EXT_IMAGE = { 'image/webp': 'webp', 'image/jpeg': 'jpg', 'image/png': 'png', 'image/gif': 'gif' };
const EXT_AUDIO = {
  'audio/webm': 'webm',
  'audio/ogg': 'ogg',
  'audio/mpeg': 'mp3',
  'audio/mp3': 'mp3',
  'audio/mp4': 'm4a',
  'audio/x-m4a': 'm4a',
  'audio/wav': 'wav',
  'audio/x-wav': 'wav',
  'audio/aac': 'aac',
  'audio/flac': 'flac',
  'audio/opus': 'opus',
};

const UPLOAD_CONFIG = {
  profile: {
    bucket: 'public',
    allowed: Object.keys(EXT_IMAGE),
    maxMB: 2,
    pathFn: ({ uid }) => `profile/${uid}/profile.webp`,
    cacheControl: 'public, max-age=60, must-revalidate',
    urlFn: (key, env) => `${getPublicMediaUrl(key, env)}?v=${Date.now()}`,
  },
  cover: {
    bucket: 'public',
    allowed: Object.keys(EXT_IMAGE),
    maxMB: 2,
    pathFn: ({ uid }) => `cover/${uid}/cover.webp`,
    cacheControl: 'public, max-age=60, must-revalidate',
    urlFn: (key, env) => `${getPublicMediaUrl(key, env)}?v=${Date.now()}`,
  },
  'chat-image': {
    bucket: 'public',
    allowed: Object.keys(EXT_IMAGE),
    maxMB: 2,
    pathFn: ({ roomId, uuid, ct }) => `homepage/images/${roomId}/${uuid}.${EXT_IMAGE[ct] || 'webp'}`,
    requiresRoomId: true,
    cacheControl: 'public, max-age=31536000, immutable',
    urlFn: (key, env) => getPublicMediaUrl(key, env),
  },
  'homepage-audio': {
    bucket: 'public',
    allowed: Object.keys(EXT_AUDIO),
    maxMB: 4,
    pathFn: ({ uuid, ct }) => `homepage/audio/${uuid}.${EXT_AUDIO[ct] || 'webm'}`,
    cacheControl: 'public, max-age=31536000, immutable',
    urlFn: (key, env) => getPublicMediaUrl(key, env),
  },
  'private-chat-image': {
    bucket: 'private',
    allowed: Object.keys(EXT_IMAGE),
    maxMB: 2,
    pathFn: ({ roomId, uuid, ct }) => `private-chat/images/${roomId}/${uuid}.${EXT_IMAGE[ct] || 'webp'}`,
    requiresRoomId: true,
    cacheControl: 'private, no-store',
    urlFn: (key) => `/api/serveMedia?key=${encodeURIComponent(key)}`,
  },
  'private-chat-audio': {
    bucket: 'private',
    allowed: Object.keys(EXT_AUDIO),
    maxMB: 4,
    pathFn: ({ roomId, uuid, ct }) => `private-chat/audio/${roomId}/${uuid}.${EXT_AUDIO[ct] || 'webm'}`,
    requiresRoomId: true,
    cacheControl: 'private, no-store',
    urlFn: (key) => `/api/serveMedia?key=${encodeURIComponent(key)}`,
  },
};

function sanitiseId(id) {
  return String(id || '').replace(/[^a-zA-Z0-9_\-]/g, '').slice(0, 128);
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

  const { uploadType, data: base64Data, roomId: rawRoomId } = body;
  const contentType = normalizeMediaContentType(body.contentType || '');

  const config = UPLOAD_CONFIG[uploadType];
  if (!config) {
    return jsonResponse({ error: `Invalid uploadType "${uploadType}". Valid: ${Object.keys(UPLOAD_CONFIG).join(', ')}` }, 400, cors);
  }

  if (!contentType || !config.allowed.includes(contentType)) {
    return jsonResponse({ error: `Unsupported contentType "${contentType}" for ${uploadType}` }, 400, cors);
  }

  if (!base64Data || typeof base64Data !== 'string') {
    return jsonResponse({ error: 'Missing or invalid file data' }, 400, cors);
  }

  if (config.requiresRoomId && !rawRoomId) {
    return jsonResponse({ error: 'roomId required for this uploadType' }, 400, cors);
  }

  const user = await verifyToken(token, null, env);
  let resolvedUid;

  if (!user.ok) {
    const isNewUserRace = user.err && /Firestore error 4/.test(user.err);
    const allowedRaceType =
      uploadType === 'profile' ||
      uploadType === 'cover' ||
      uploadType === 'homepage-audio' ||
      uploadType === 'private-chat-audio';

    if (allowedRaceType && isNewUserRace) {
      try {
        const payload = await verifyFirebaseIdToken(token, env);
        const isAnon = payload?.firebase?.sign_in_provider === 'anonymous';
        if (isAnon && (uploadType === 'profile' || uploadType === 'cover')) {
          return jsonResponse({ error: 'Registered accounts only' }, 403, cors);
        }
        resolvedUid = payload.uid;
      } catch {
        return jsonResponse({ error: 'Authentication failed' }, 401, cors);
      }
    } else {
      return jsonResponse({ error: user.err }, 401, cors);
    }
  } else {
    const guestAllowed = uploadType === 'homepage-audio' || uploadType === 'private-chat-audio';
    if (user.role === 'guest' && !guestAllowed) {
      return jsonResponse({ error: 'Registered accounts only' }, 403, cors);
    }
    resolvedUid = user.uid;
  }

  let bytes;
  try {
    bytes = base64ToBytes(base64Data);
  } catch {
    return jsonResponse({ error: 'Invalid base64 data' }, 400, cors);
  }

  const maxBytes = config.maxMB * 1024 * 1024;
  if (bytes.length > maxBytes) {
    return jsonResponse({ error: `File too large (max ${config.maxMB} MB). Compress before uploading.` }, 413, cors);
  }

  if (!verifyFileSignature(bytes, contentType)) {
    return jsonResponse({ error: `File content does not match declared type "${contentType}"` }, 400, cors);
  }

  const roomId = sanitiseId(rawRoomId);
  const uuid = crypto.randomUUID();
  const key = config.pathFn({ uid: resolvedUid, roomId, uuid, ct: contentType });

  try {
    await putObject(config.bucket, key, bytes, contentType, config.cacheControl, env);
  } catch (e) {
    console.error('[uploadMedia] R2 upload failed:', e.message);
    return jsonResponse({ error: 'Storage upload failed. Please try again.' }, 503, cors);
  }

  let url;
  try {
    url = config.urlFn(key, env);
  } catch (e) {
    console.warn('[uploadMedia] Public URL not available, falling back to proxy:', e.message);
    url = `/api/serveMedia?key=${encodeURIComponent(key)}${
      uploadType === 'profile' || uploadType === 'cover' ? `&v=${Date.now()}` : ''
    }`;
  }

  return jsonResponse({ key, url }, 200, cors);
}
