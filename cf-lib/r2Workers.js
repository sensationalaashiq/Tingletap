// Dual-bucket Cloudflare R2 storage module for Cloudflare Workers / Pages Functions.
// Supports:
//   1) Native Cloudflare R2 Bucket Bindings (env.R2_PUBLIC / env.R2_PRIVATE) as primary fast path
//   2) AWS SigV4 S3 HTTP REST API (via pure WebCrypto) for presigned URLs and environments without bindings.

import { awsSigV4SignRequest, awsSigV4PresignUrl } from './cryptoWorkers.js';

export function getPublicBucketName(env = {}) {
  const name =
    env.R2_PUBLIC_BUCKET ||
    env.R2_Public_Bucket ||
    env.R2_PUBLIC_BUCKET_NAME;
  if (!name) {
    throw new Error('No public R2 bucket configured. Set R2_PUBLIC_BUCKET in Cloudflare env vars.');
  }
  return name;
}

export function getPrivateBucketName(env = {}) {
  const name =
    env.R2_PRIVATE_BUCKET ||
    env.R2_Private_Bucket ||
    env.R2_PRIVATE_BUCKET_NAME;
  if (!name) {
    throw new Error('No private R2 bucket configured. Set R2_PRIVATE_BUCKET in Cloudflare env vars.');
  }
  return name;
}

export function getPublicMediaUrl(key, env = {}) {
  const base = String(env.R2_PUBLIC_BUCKET_URL || '').replace(/\/$/, '');
  if (!base) {
    throw new Error('R2_PUBLIC_BUCKET_URL env var not set.');
  }
  return `${base}/${key}`;
}

export function bucketTypeForKey(key) {
  if (
    key.startsWith('badge/') ||
    key.startsWith('rj/') ||
    key.startsWith('private-chat/') ||
    key.startsWith('verifications/') ||
    key.startsWith('rj-verifications/')
  ) {
    return 'private';
  }
  if (
    key.startsWith('profile/') ||
    key.startsWith('cover/') ||
    key.startsWith('homepage/')
  ) {
    return 'public';
  }
  // Legacy prefixes live in the private bucket
  return 'private';
}

function getBinding(type, env = {}) {
  if (type === 'public') {
    return env.R2_PUBLIC || env.R2_Public_Bucket || null;
  }
  return env.R2_PRIVATE || env.R2_Private_Bucket || null;
}

function getS3Config(env = {}) {
  const accountId = env.R2_ACCOUNT_ID;
  const accessKeyId = env.R2_ACCESS_KEY_ID;
  const secretAccessKey = env.R2_SECRET_ACCESS_KEY;
  if (!accountId || !accessKeyId || !secretAccessKey) {
    throw new Error('R2 credentials not configured (R2_ACCOUNT_ID / R2_ACCESS_KEY_ID / R2_SECRET_ACCESS_KEY).');
  }
  const endpoint = env.R2_ENDPOINT || `https://${accountId}.r2.cloudflarestorage.com`;
  return { accountId, accessKeyId, secretAccessKey, endpoint };
}

function resolveBucketName(type, env = {}) {
  return type === 'public' ? getPublicBucketName(env) : getPrivateBucketName(env);
}

/**
 * Put an object into either 'public' or 'private' R2 bucket.
 * Prefers native R2 binding, falls back to SigV4 S3 HTTP PUT.
 */
export async function putObject(type, key, bytes, contentType, cacheControl = null, env = {}) {
  const binding = getBinding(type, env);
  if (binding) {
    const httpMetadata = { contentType };
    if (cacheControl) httpMetadata.cacheControl = cacheControl;
    await binding.put(key, bytes, { httpMetadata });
    return;
  }

  const { accessKeyId, secretAccessKey, endpoint } = getS3Config(env);
  const bucket = resolveBucketName(type, env);
  const signed = await awsSigV4SignRequest({
    method: 'PUT',
    endpoint,
    bucket,
    key,
    accessKeyId,
    secretAccessKey,
    body: bytes,
    headers: {
      'Content-Type': contentType,
      ...(cacheControl ? { 'Cache-Control': cacheControl } : {}),
    },
  });

  const res = await fetch(signed.url, {
    method: 'PUT',
    headers: signed.headers,
    body: bytes,
    signal: AbortSignal.timeout(20000),
  });
  if (!res.ok) {
    const text = await res.text().catch(() => '');
    throw new Error(`R2 PUT failed (${res.status}): ${text.slice(0, 200)}`);
  }
}

export async function putPublicObject(key, bytes, contentType, cacheControl, env = {}) {
  await putObject('public', key, bytes, contentType, cacheControl, env);
  return getPublicMediaUrl(key, env);
}

export async function putPrivateObject(key, bytes, contentType, env = {}) {
  await putObject('private', key, bytes, contentType, null, env);
  return key;
}

/**
 * Fetch an object from either 'public' or 'private' R2 bucket.
 * Returns { body: ReadableStream | ArrayBuffer, contentType, size } or null if 404.
 */
export async function getObject(type, key, env = {}) {
  const binding = getBinding(type, env);
  if (binding) {
    const obj = await binding.get(key);
    if (!obj) return null;
    return {
      body: obj.body,
      contentType: obj.httpMetadata?.contentType || 'application/octet-stream',
      size: obj.size,
    };
  }

  const { accessKeyId, secretAccessKey, endpoint } = getS3Config(env);
  const bucket = resolveBucketName(type, env);
  const signed = await awsSigV4SignRequest({
    method: 'GET',
    endpoint,
    bucket,
    key,
    accessKeyId,
    secretAccessKey,
    query: { 'response-content-disposition': 'inline' },
  });

  const res = await fetch(signed.url, {
    method: 'GET',
    headers: signed.headers,
    signal: AbortSignal.timeout(20000),
  });
  if (res.status === 404) return null;
  if (!res.ok) {
    throw new Error(`R2 GET failed (${res.status})`);
  }
  const lenHeader = res.headers.get('content-length');
  return {
    body: res.body,
    contentType: res.headers.get('content-type') || 'application/octet-stream',
    size: lenHeader ? Number(lenHeader) : null,
  };
}

export async function objectExists(key, env = {}) {
  const type = bucketTypeForKey(key);
  const binding = getBinding(type, env);
  if (binding) {
    const head = await binding.head(key);
    return Boolean(head);
  }

  try {
    const { accessKeyId, secretAccessKey, endpoint } = getS3Config(env);
    const bucket = resolveBucketName(type, env);
    const signed = await awsSigV4SignRequest({
      method: 'HEAD',
      endpoint,
      bucket,
      key,
      accessKeyId,
      secretAccessKey,
    });
    const res = await fetch(signed.url, {
      method: 'HEAD',
      headers: signed.headers,
      signal: AbortSignal.timeout(10000),
    });
    return res.ok;
  } catch {
    return false;
  }
}

export async function deleteObjects(keys, env = {}) {
  if (!keys?.length) return;
  await Promise.allSettled(
    keys.map(async (key) => {
      const type = bucketTypeForKey(key);
      const binding = getBinding(type, env);
      if (binding) {
        await binding.delete(key);
        return;
      }
      const { accessKeyId, secretAccessKey, endpoint } = getS3Config(env);
      const bucket = resolveBucketName(type, env);
      const signed = await awsSigV4SignRequest({
        method: 'DELETE',
        endpoint,
        bucket,
        key,
        accessKeyId,
        secretAccessKey,
      });
      await fetch(signed.url, {
        method: 'DELETE',
        headers: signed.headers,
        signal: AbortSignal.timeout(10000),
      });
    })
  );
}

export async function createPresignedGetUrl(key, expiresIn = 300, env = {}) {
  const type = bucketTypeForKey(key);
  const { accessKeyId, secretAccessKey, endpoint } = getS3Config(env);
  const bucket = resolveBucketName(type, env);
  return awsSigV4PresignUrl({
    method: 'GET',
    endpoint,
    bucket,
    key,
    accessKeyId,
    secretAccessKey,
    expiresIn,
    responseContentDisposition: 'inline',
  });
}

export async function createPresignedPutUrl(key, contentType, expiresIn = 300, env = {}) {
  const { accessKeyId, secretAccessKey, endpoint } = getS3Config(env);
  const bucket = getPrivateBucketName(env);
  return awsSigV4PresignUrl({
    method: 'PUT',
    endpoint,
    bucket,
    key,
    accessKeyId,
    secretAccessKey,
    expiresIn,
    contentType,
  });
}

export async function createPublicPresignedPutUrl(key, contentType, expiresIn = 600, env = {}) {
  const { accessKeyId, secretAccessKey, endpoint } = getS3Config(env);
  const bucket = getPublicBucketName(env);
  return awsSigV4PresignUrl({
    method: 'PUT',
    endpoint,
    bucket,
    key,
    accessKeyId,
    secretAccessKey,
    expiresIn,
    contentType,
  });
}
