// Pure Web-API HTTP, CORS, IP extraction, and constant-time comparison helpers for Cloudflare Pages Functions.

const DEFAULT_ORIGINS = [
  'https://tingletap.com',
  'https://www.tingletap.com',
];

function isOriginAllowed(origin, requestUrl, env = {}) {
  if (!origin) return false;
  try {
    const parsedOrigin = new URL(origin);
    const reqUrl = new URL(requestUrl);
    if (origin === reqUrl.origin) return true;

    const hostname = parsedOrigin.hostname.toLowerCase();
    if (
      hostname === 'localhost' ||
      hostname === '127.0.0.1' ||
      hostname.endsWith('.pages.dev') ||
      hostname === 'tingletap.com' ||
      hostname.endsWith('.tingletap.com')
    ) {
      return parsedOrigin.protocol === 'https:' || hostname === 'localhost' || hostname === '127.0.0.1';
    }

    const configured = String(env.ALLOWED_ORIGIN || '')
      .split(',')
      .map(s => s.trim().replace(/\/$/, ''))
      .filter(Boolean);
    const allAllowed = [...DEFAULT_ORIGINS, ...configured];
    return allAllowed.includes(origin.replace(/\/$/, ''));
  } catch {
    return false;
  }
}

/**
 * Resolve CORS headers safely.
 * Authenticated routes never receive wildcard '*'; they reflect verified origins or same-origin.
 */
export function buildCorsHeaders(request, env = {}, {
  methods = 'POST, OPTIONS',
  headers = 'Content-Type, Authorization',
  allowPublicWildcard = false,
} = {}) {
  const origin = request.headers.get('origin') || '';
  const configured = String(env.ALLOWED_ORIGIN || '')
    .split(',')
    .map(s => s.trim().replace(/\/$/, ''))
    .filter(Boolean);

  let allowOrigin;
  if (allowPublicWildcard && configured.length === 0) {
    allowOrigin = '*';
  } else if (origin && isOriginAllowed(origin, request.url, env)) {
    allowOrigin = origin;
  } else if (configured.length > 0) {
    allowOrigin = configured[0];
  } else {
    try {
      allowOrigin = new URL(request.url).origin;
    } catch {
      allowOrigin = DEFAULT_ORIGINS[0];
    }
  }

  const cors = {
    'Access-Control-Allow-Origin': allowOrigin,
    'Access-Control-Allow-Methods': methods,
  };
  if (headers) cors['Access-Control-Allow-Headers'] = headers;
  if (allowOrigin !== '*') cors['Vary'] = 'Origin';
  return cors;
}

export function jsonResponse(data, status = 200, corsHeaders = {}, extraHeaders = {}) {
  return new Response(JSON.stringify(data), {
    status,
    headers: {
      'Content-Type': 'application/json',
      ...corsHeaders,
      ...extraHeaders,
    },
  });
}

export function emptyResponse(status = 204, corsHeaders = {}) {
  return new Response(null, { status, headers: corsHeaders });
}

export function textResponse(body, status = 200, extraHeaders = {}) {
  return new Response(body, {
    status,
    headers: { 'Content-Type': 'text/plain; charset=utf-8', ...extraHeaders },
  });
}

export function getClientIP(request) {
  const cfIp = request.headers.get('cf-connecting-ip');
  if (cfIp) return cfIp.trim();
  const xff = request.headers.get('x-forwarded-for');
  if (xff) return xff.split(',')[0].trim();
  const realIp = request.headers.get('x-real-ip') || request.headers.get('client-ip');
  return realIp ? realIp.trim() : 'unknown';
}

export async function parseJsonBody(request) {
  const raw = await request.text();
  if (!raw) return {};
  return JSON.parse(raw);
}

export function validateEmail(email) {
  return typeof email === 'string' && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email.trim());
}

export function sanitizeString(val, maxLen = 500) {
  if (typeof val !== 'string') return '';
  return val.trim().slice(0, maxLen);
}

/**
 * Constant-time UTF-8 string comparison (safe replacement for node:crypto timingSafeEqual).
 */
export function timingSafeEqualStr(a, b) {
  const enc = new TextEncoder();
  const ab = enc.encode(String(a || ''));
  const bb = enc.encode(String(b || ''));
  if (ab.length === 0 || bb.length === 0 || ab.length !== bb.length) return false;
  let diff = 0;
  for (let i = 0; i < ab.length; i++) {
    diff |= ab[i] ^ bb[i];
  }
  return diff === 0;
}

export function extractBearerToken(request) {
  const authHeader = request.headers.get('authorization') || '';
  const match = authHeader.match(/^Bearer\s+(.+)$/i);
  return match ? match[1].trim() : '';
}
