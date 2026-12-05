// Cloudflare Pages Function: /api/serveMedia
// Public media proxy fetching objects from R2 (native binding or SigV4 fallback) and streaming inline.

import { buildCorsHeaders, emptyResponse } from '../../cf-lib/http.js';
import { getObject } from '../../cf-lib/r2Workers.js';
import { base64ToBytes } from '../../cf-lib/cryptoWorkers.js';

const LEGACY_PREFIXES = [
  'profiles/',
  'covers/',
  'chat-images/',
  'chat-audio/',
  'homepage-audio/',
  'verifications/',
  'rj-verifications/',
];

const PUBLIC_BUCKET_PREFIXES = [
  'profile/',
  'cover/',
  'homepage/images/',
  'homepage/audio/',
];

const PRIVATE_CHAT_PREFIXES = [
  'private-chat/images/',
  'private-chat/audio/',
];

const TRANSPARENT_PNG_B64 = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==';

export async function onRequest(context) {
  const { request, env } = context;
  const cors = buildCorsHeaders(request, env, {
    methods: 'GET, OPTIONS',
    headers: '',
    allowPublicWildcard: true,
  });

  if (request.method === 'OPTIONS') return emptyResponse(204, cors);

  const key = new URL(request.url).searchParams.get('key');
  if (!key) return new Response('Missing key', { status: 400, headers: cors });

  let decoded;
  try {
    decoded = decodeURIComponent(key);
  } catch {
    return new Response('Invalid key', { status: 400, headers: cors });
  }

  if (decoded.includes('..') || decoded.startsWith('/') || decoded.startsWith('\\')) {
    return new Response('Invalid key', { status: 400, headers: cors });
  }

  const isLegacy      = LEGACY_PREFIXES.some(p => decoded.startsWith(p));
  const isPrivateChat = PRIVATE_CHAT_PREFIXES.some(p => decoded.startsWith(p));
  const isPublicNew   = PUBLIC_BUCKET_PREFIXES.some(p => decoded.startsWith(p));

  if (!isLegacy && !isPrivateChat && !isPublicNew) {
    return new Response('Forbidden', { status: 403, headers: cors });
  }

  const bucketType = isPublicNew ? 'public' : 'private';

  try {
    const obj = await getObject(bucketType, decoded, env);
    if (!obj) {
      return new Response(base64ToBytes(TRANSPARENT_PNG_B64), {
        status: 404,
        headers: { 'Content-Type': 'image/png', ...cors },
      });
    }

    return new Response(obj.body, {
      status: 200,
      headers: {
        ...cors,
        'Content-Type': obj.contentType || 'application/octet-stream',
        'Content-Disposition': 'inline',
        'Cache-Control': isPrivateChat
          ? 'private, max-age=3600'
          : 'public, max-age=86400, stale-while-revalidate=3600',
        ...(obj.size !== null && obj.size !== undefined ? { 'Content-Length': String(obj.size) } : {}),
      },
    });
  } catch (e) {
    console.error('[serveMedia] R2 error:', e.message, 'key:', decoded);
    return new Response(base64ToBytes(TRANSPARENT_PNG_B64), {
      status: 404,
      headers: { 'Content-Type': 'image/png', ...cors },
    });
  }
}
