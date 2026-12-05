// Cloudflare Pages Function: /api/freeMediaUpload
// Free temporary-media upload proxy -> uguu.se fallback when R2 is unavailable.

import { buildCorsHeaders, emptyResponse, extractBearerToken, jsonResponse, parseJsonBody } from '../../cf-lib/http.js';
import { verifyToken, verifyFirebaseIdToken } from '../../cf-lib/firebaseWorkers.js';
import { base64ToBytes } from '../../cf-lib/cryptoWorkers.js';
import { verifyFileSignature, normalizeMediaContentType } from '../../cf-lib/fileSignature.js';

const EXT_MAP = {
  'image/webp': 'webp',
  'image/jpeg': 'jpg',
  'image/png': 'png',
  'image/gif': 'gif',
  'audio/webm': 'webm',
  'audio/ogg': 'ogg',
  'audio/mpeg': 'mp3',
  'audio/mp4': 'm4a',
  'audio/wav': 'wav',
  'audio/aac': 'aac',
  'audio/flac': 'flac',
};

const MAX_BYTES = 4.2 * 1024 * 1024;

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

  const { data: base64Data, contentType: rawCT, filename: rawName } = body;
  const contentType = normalizeMediaContentType(rawCT);

  if (!contentType || !EXT_MAP[contentType]) {
    return jsonResponse({ error: `Unsupported media type "${contentType || 'unknown'}"` }, 400, cors);
  }
  if (!base64Data || typeof base64Data !== 'string') {
    return jsonResponse({ error: 'Missing file data' }, 400, cors);
  }

  const user = await verifyToken(token, null, env);
  if (!user.ok) {
    const isMissingUserDoc = user.err && /Firestore error 404/.test(user.err);
    if (isMissingUserDoc) {
      try {
        await verifyFirebaseIdToken(token, env);
      } catch {
        return jsonResponse({ error: 'Authentication failed' }, 401, cors);
      }
    } else {
      return jsonResponse({ error: user.err || 'Authentication failed' }, 401, cors);
    }
  }

  let bytes;
  try {
    bytes = base64ToBytes(base64Data);
  } catch {
    return jsonResponse({ error: 'Invalid base64 payload' }, 400, cors);
  }

  if (!bytes.length || bytes.length > MAX_BYTES) {
    return jsonResponse({ error: 'File exceeds 4 MB upload limit' }, 413, cors);
  }

  if (!verifyFileSignature(bytes, contentType)) {
    return jsonResponse({ error: `File signature does not match "${contentType}"` }, 400, cors);
  }

  const ext = EXT_MAP[contentType] || 'bin';
  const safeName = String(rawName || `tingletap-media.${ext}`)
    .replace(/[^a-zA-Z0-9._-]/g, '_')
    .slice(0, 64);
  const finalName = safeName.includes('.') ? safeName : `${safeName}.${ext}`;

  try {
    const form = new FormData();
    const blob = new Blob([bytes], { type: contentType });
    form.append('files[]', blob, finalName);

    const upstream = await fetch('https://uguu.se/upload', {
      method: 'POST',
      body: form,
      signal: AbortSignal.timeout(20000),
    });

    if (!upstream.ok) {
      const text = await upstream.text().catch(() => '');
      return jsonResponse({ error: `Free host upload failed (${upstream.status}) ${text.slice(0, 120)}` }, 502, cors);
    }

    const result = await upstream.json();
    const uploadedUrl = result?.files?.[0]?.url;
    if (!result?.success || !uploadedUrl) {
      return jsonResponse({ error: 'Free host did not return a media URL' }, 502, cors);
    }

    return jsonResponse({ key: null, url: uploadedUrl, provider: 'uguu' }, 200, cors);
  } catch (err) {
    console.error('[freeMediaUpload] upstream error:', err);
    return jsonResponse({ error: 'Media hosting request failed' }, 502, cors);
  }
}
