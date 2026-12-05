// Pure WebCrypto utilities for Cloudflare Workers:
// Base64 / Base64URL without Node Buffer, PEM PKCS#8 RS256 JWT signing,
// SHA-256, HMAC-SHA256, and AWS Signature Version 4 (R2 S3 REST + Presigned URLs).

const TEXT_ENCODER = new TextEncoder();
const TEXT_DECODER = new TextDecoder();

export function bytesToBase64(bytes) {
  const u8 = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  let binary = '';
  const chunkSize = 0x8000;
  for (let i = 0; i < u8.length; i += chunkSize) {
    binary += String.fromCharCode(...u8.subarray(i, i + chunkSize));
  }
  return btoa(binary);
}

export function base64ToBytes(b64) {
  const cleaned = String(b64 || '')
    .replace(/^data:[^;]+;base64,/, '')
    .replace(/\s+/g, '')
    .replace(/-/g, '+')
    .replace(/_/g, '/');
  const pad = cleaned.length % 4;
  const padded = pad ? cleaned + '='.repeat(4 - pad) : cleaned;
  const binary = atob(padded);
  const out = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    out[i] = binary.charCodeAt(i);
  }
  return out;
}

export function bytesToBase64Url(bytes) {
  return bytesToBase64(bytes)
    .replace(/\+/g, '-')
    .replace(/\//g, '_')
    .replace(/=+$/, '');
}

export function strToBase64Url(str) {
  return bytesToBase64Url(TEXT_ENCODER.encode(str));
}

export function base64UrlToBytes(b64u) {
  return base64ToBytes(b64u);
}

export function base64UrlToStr(b64u) {
  return TEXT_DECODER.decode(base64UrlToBytes(b64u));
}

export function bytesToHex(bytes) {
  const u8 = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  let hex = '';
  for (let i = 0; i < u8.length; i++) {
    hex += u8[i].toString(16).padStart(2, '0');
  }
  return hex;
}

export async function sha256Bytes(data) {
  const input = typeof data === 'string'
    ? TEXT_ENCODER.encode(data)
    : (data instanceof Uint8Array ? data : new Uint8Array(data));
  const buf = await crypto.subtle.digest('SHA-256', input);
  return new Uint8Array(buf);
}

export async function sha256Hex(data) {
  return bytesToHex(await sha256Bytes(data));
}

export async function hmacSha256(key, data) {
  const keyBytes = typeof key === 'string' ? TEXT_ENCODER.encode(key) : key;
  const dataBytes = typeof data === 'string' ? TEXT_ENCODER.encode(data) : data;
  const cryptoKey = await crypto.subtle.importKey(
    'raw',
    keyBytes,
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign']
  );
  const sig = await crypto.subtle.sign('HMAC', cryptoKey, dataBytes);
  return new Uint8Array(sig);
}

const _pkcs8KeyCache = new Map();

export async function importPkcs8PrivateKey(pem) {
  const normalized = String(pem || '').replace(/\\n/g, '\n').trim();
  const cached = _pkcs8KeyCache.get(normalized);
  if (cached) return cached;

  const b64Body = normalized
    .replace(/-----BEGIN [^-]+-----/g, '')
    .replace(/-----END [^-]+-----/g, '')
    .replace(/\s+/g, '');

  const der = base64ToBytes(b64Body);
  const key = await crypto.subtle.importKey(
    'pkcs8',
    der.buffer,
    { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' },
    false,
    ['sign']
  );
  _pkcs8KeyCache.set(normalized, key);
  return key;
}

export async function signRs256Jwt({ header = { alg: 'RS256', typ: 'JWT' }, payload, privateKeyPem }) {
  const signingInput = `${strToBase64Url(JSON.stringify(header))}.${strToBase64Url(JSON.stringify(payload))}`;
  const key = await importPkcs8PrivateKey(privateKeyPem);
  const sig = await crypto.subtle.sign('RSASSA-PKCS1-v1_5', key, TEXT_ENCODER.encode(signingInput));
  return `${signingInput}.${bytesToBase64Url(new Uint8Array(sig))}`;
}

// ── AWS SigV4 helpers for Cloudflare R2 S3-compatible endpoint ────────────────

function rfc3986Encode(str) {
  return encodeURIComponent(str).replace(/[!'()*]/g, c => `%${c.charCodeAt(0).toString(16).toUpperCase()}`);
}

function encodeS3Path(path) {
  return path
    .split('/')
    .map(seg => rfc3986Encode(seg))
    .join('/');
}

function formatAmzDates(date = new Date()) {
  const iso = date.toISOString(); // 2026-12-04T06:05:17.123Z
  const dateStamp = iso.slice(0, 10).replace(/-/g, '');
  const amzDate = `${dateStamp}T${iso.slice(11, 19).replace(/:/g, '')}Z`;
  return { dateStamp, amzDate };
}

async function deriveSigningKey(secretAccessKey, dateStamp, region, service) {
  const kDate = await hmacSha256(`AWS4${secretAccessKey}`, dateStamp);
  const kRegion = await hmacSha256(kDate, region);
  const kService = await hmacSha256(kRegion, service);
  return hmacSha256(kService, 'aws4_request');
}

export async function awsSigV4SignRequest({
  method,
  endpoint,
  bucket,
  key,
  accessKeyId,
  secretAccessKey,
  region = 'auto',
  service = 's3',
  body = null,
  headers = {},
  query = {},
}) {
  const baseUrl = new URL(endpoint);
  const host = baseUrl.host;
  const canonicalUri = encodeS3Path(`/${bucket}/${key}`.replace(/\/+/g, '/'));
  const { dateStamp, amzDate } = formatAmzDates();

  const payloadHash = body === null || body === undefined
    ? 'UNSIGNED-PAYLOAD'
    : await sha256Hex(body);

  const normalizedHeaders = {
    host,
    'x-amz-content-sha256': payloadHash,
    'x-amz-date': amzDate,
  };
  for (const [k, v] of Object.entries(headers)) {
    if (v !== undefined && v !== null && v !== '') {
      normalizedHeaders[k.toLowerCase()] = String(v).trim();
    }
  }

  const sortedHeaderKeys = Object.keys(normalizedHeaders).sort();
  const canonicalHeaders = sortedHeaderKeys
    .map(k => `${k}:${normalizedHeaders[k]}\n`)
    .join('');
  const signedHeaders = sortedHeaderKeys.join(';');

  const queryPairs = Object.entries(query)
    .filter(([, v]) => v !== undefined && v !== null)
    .map(([k, v]) => [rfc3986Encode(k), rfc3986Encode(String(v))])
    .sort((a, b) => (a[0] === b[0] ? (a[1] < b[1] ? -1 : a[1] > b[1] ? 1 : 0) : (a[0] < b[0] ? -1 : 1)));
  const canonicalQuery = queryPairs.map(([k, v]) => `${k}=${v}`).join('&');

  const canonicalRequest = [
    method.toUpperCase(),
    canonicalUri,
    canonicalQuery,
    canonicalHeaders,
    signedHeaders,
    payloadHash,
  ].join('\n');

  const credentialScope = `${dateStamp}/${region}/${service}/aws4_request`;
  const stringToSign = [
    'AWS4-HMAC-SHA256',
    amzDate,
    credentialScope,
    await sha256Hex(canonicalRequest),
  ].join('\n');

  const signingKey = await deriveSigningKey(secretAccessKey, dateStamp, region, service);
  const signature = bytesToHex(await hmacSha256(signingKey, stringToSign));

  const authorization =
    `AWS4-HMAC-SHA256 Credential=${accessKeyId}/${credentialScope}, ` +
    `SignedHeaders=${signedHeaders}, Signature=${signature}`;

  const outHeaders = { ...normalizedHeaders, Authorization: authorization };
  delete outHeaders.host;

  const finalUrl = `${baseUrl.origin}${canonicalUri}${canonicalQuery ? `?${canonicalQuery}` : ''}`;
  return { url: finalUrl, headers: outHeaders };
}

export async function awsSigV4PresignUrl({
  method = 'GET',
  endpoint,
  bucket,
  key,
  accessKeyId,
  secretAccessKey,
  expiresIn = 300,
  region = 'auto',
  service = 's3',
  contentType = null,
  responseContentDisposition = null,
}) {
  const baseUrl = new URL(endpoint);
  const host = baseUrl.host;
  const canonicalUri = encodeS3Path(`/${bucket}/${key}`.replace(/\/+/g, '/'));
  const { dateStamp, amzDate } = formatAmzDates();
  const credentialScope = `${dateStamp}/${region}/${service}/aws4_request`;

  const signedHeaderMap = { host };
  if (contentType && method.toUpperCase() === 'PUT') {
    signedHeaderMap['content-type'] = contentType;
  }
  const sortedHeaderKeys = Object.keys(signedHeaderMap).sort();
  const canonicalHeaders = sortedHeaderKeys.map(k => `${k}:${signedHeaderMap[k]}\n`).join('');
  const signedHeaders = sortedHeaderKeys.join(';');

  const queryParams = {
    'X-Amz-Algorithm': 'AWS4-HMAC-SHA256',
    'X-Amz-Credential': `${accessKeyId}/${credentialScope}`,
    'X-Amz-Date': amzDate,
    'X-Amz-Expires': String(Math.max(1, Math.min(604800, Number(expiresIn) || 300))),
    'X-Amz-SignedHeaders': signedHeaders,
  };
  if (responseContentDisposition) {
    queryParams['response-content-disposition'] = responseContentDisposition;
  }

  const queryPairs = Object.entries(queryParams)
    .map(([k, v]) => [rfc3986Encode(k), rfc3986Encode(String(v))])
    .sort((a, b) => (a[0] === b[0] ? (a[1] < b[1] ? -1 : a[1] > b[1] ? 1 : 0) : (a[0] < b[0] ? -1 : 1)));
  const canonicalQuery = queryPairs.map(([k, v]) => `${k}=${v}`).join('&');

  const canonicalRequest = [
    method.toUpperCase(),
    canonicalUri,
    canonicalQuery,
    canonicalHeaders,
    signedHeaders,
    'UNSIGNED-PAYLOAD',
  ].join('\n');

  const stringToSign = [
    'AWS4-HMAC-SHA256',
    amzDate,
    credentialScope,
    await sha256Hex(canonicalRequest),
  ].join('\n');

  const signingKey = await deriveSigningKey(secretAccessKey, dateStamp, region, service);
  const signature = bytesToHex(await hmacSha256(signingKey, stringToSign));

  return `${baseUrl.origin}${canonicalUri}?${canonicalQuery}&X-Amz-Signature=${signature}`;
}
