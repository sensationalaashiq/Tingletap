// Cloudflare Pages Function: /api/uploadRJMedia
// Uploads base64-encoded RJ verification audio to PRIVATE R2 bucket.

import { buildCorsHeaders, emptyResponse, extractBearerToken, jsonResponse, parseJsonBody } from '../../cf-lib/http.js';
import { verifyToken } from '../../cf-lib/firebaseWorkers.js';
import { putPrivateObject } from '../../cf-lib/r2Workers.js';
import { verifyFileSignature } from '../../cf-lib/fileSignature.js';
import { base64ToBytes } from '../../cf-lib/cryptoWorkers.js';

const ALLOWED_MIME = ['audio/webm', 'audio/mp4', 'audio/ogg', 'audio/mpeg', 'audio/wav'];
const MAX_BYTES = 3 * 1024 * 1024;
const ALLOWED_SECTIONS = ['intro', 'song', 'welcome'];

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

  const { section, data: base64Data } = body;
  const contentType = String(body.contentType || '').split(';')[0].trim().toLowerCase();

  if (!section || !ALLOWED_SECTIONS.includes(section)) {
    return jsonResponse({ error: 'section must be "intro", "song", or "welcome"' }, 400, cors);
  }
  if (!contentType || !ALLOWED_MIME.includes(contentType)) {
    return jsonResponse({ error: `Unsupported contentType "${contentType}"` }, 400, cors);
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

  if (bytes.length > MAX_BYTES) {
    const mb = (MAX_BYTES / 1024 / 1024).toFixed(1);
    return jsonResponse({ error: `File too large for proxy upload (max ${mb} MB). Reduce recording length.` }, 413, cors);
  }

  if (!verifyFileSignature(bytes, contentType)) {
    return jsonResponse({ error: `File content does not match declared type "${contentType}"` }, 400, cors);
  }

  const ext = contentType.includes('mp4') ? 'mp4'
            : contentType.includes('ogg') ? 'ogg'
            : contentType.includes('wav') ? 'wav'
            : 'webm';
  const key = `rj/${user.uid}/${section}-${crypto.randomUUID()}.${ext}`;

  try {
    await putPrivateObject(key, bytes, contentType, env);
  } catch (e) {
    console.error('[uploadRJMedia] R2 upload failed:', e.message);
    return jsonResponse({ error: 'Storage upload failed. Please try again.' }, 503, cors);
  }

  return jsonResponse({ key, contentType }, 200, cors);
}
