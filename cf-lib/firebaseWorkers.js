// Workers-compatible Firebase Auth + Firestore REST client (zero firebase-admin dependency).
// Uses Google JWKS RS256 verification via crypto.subtle + Service Account OAuth2 JWT assertions.

import {
  base64UrlToStr,
  base64UrlToBytes,
  signRs256Jwt,
} from './cryptoWorkers.js';

const GOOGLE_JWKS_URL =
  'https://www.googleapis.com/service_accounts/v1/jwk/securetoken@system.gserviceaccount.com';
const OAUTH_TOKEN_URL = 'https://oauth2.googleapis.com/token';
const ID_TOOLKIT_BASE = 'https://identitytoolkit.googleapis.com/v1';

// In-memory rate-limit fallback when Firestore/Service Account is unavailable
const memRateLimits = new Map();

// Cached JWKS keys & OAuth2 access tokens
let _jwksCache = { keys: new Map(), expiresAt: 0 };
const _saTokenCache = new Map();

export function getProjectId(env = {}) {
  return env.FIREBASE_PROJECT_ID || env.VITE_FIREBASE_PROJECT_ID || '';
}

export function fsBase(env = {}) {
  const pid = getProjectId(env);
  if (!pid) throw new Error('FIREBASE_PROJECT_ID is not configured');
  return `https://firestore.googleapis.com/v1/projects/${pid}/databases/(default)/documents`;
}

export function hasServiceAccount(env = {}) {
  return Boolean(
    getProjectId(env) &&
    env.FIREBASE_CLIENT_EMAIL &&
    env.FIREBASE_PRIVATE_KEY
  );
}

// ── JWT decode (unverified payload inspection only) ────────────────────────────

export function decodeJwt(token) {
  try {
    const parts = String(token || '').split('.');
    if (parts.length !== 3) return null;
    return JSON.parse(base64UrlToStr(parts[1]));
  } catch {
    return null;
  }
}

// ── Google JWKS cryptographic RS256 verification for Firebase ID tokens ────────

async function getGoogleJwks(forceRefresh = false) {
  const now = Date.now();
  if (!forceRefresh && _jwksCache.keys.size > 0 && now < _jwksCache.expiresAt) {
    return _jwksCache.keys;
  }

  const res = await fetch(GOOGLE_JWKS_URL, { signal: AbortSignal.timeout(8000) });
  if (!res.ok) throw new Error(`Failed to fetch Google JWKS: ${res.status}`);
  const data = await res.json();

  const cacheControl = res.headers.get('cache-control') || '';
  const maxAgeMatch = cacheControl.match(/max-age=(\d+)/i);
  const ttlMs = maxAgeMatch ? Math.max(60, Number(maxAgeMatch[1])) * 1000 : 3600 * 1000;

  const keyMap = new Map();
  for (const jwk of data.keys || []) {
    if (!jwk.kid) continue;
    const cryptoKey = await crypto.subtle.importKey(
      'jwk',
      jwk,
      { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' },
      false,
      ['verify']
    );
    keyMap.set(jwk.kid, cryptoKey);
  }

  _jwksCache = { keys: keyMap, expiresAt: now + ttlMs };
  return keyMap;
}

/**
 * Cryptographically verify a Firebase ID token signature & standard claims.
 * Supports test-injected jwksOverride only when explicitly supplied in unit tests.
 */
export async function verifyFirebaseIdToken(token, env = {}, { jwksOverride = null } = {}) {
  const projectId = getProjectId(env);
  if (!projectId) throw new Error('FIREBASE_PROJECT_ID not set');

  const parts = String(token || '').split('.');
  if (parts.length !== 3) throw new Error('Malformed JWT');

  let header, payload;
  try {
    header = JSON.parse(base64UrlToStr(parts[0]));
    payload = JSON.parse(base64UrlToStr(parts[1]));
  } catch {
    throw new Error('Invalid JWT encoding');
  }

  if (header.alg !== 'RS256') throw new Error('Unsupported JWT algorithm');
  if (!header.kid) throw new Error('Missing JWT kid');

  const nowSec = Math.floor(Date.now() / 1000);
  if (typeof payload.exp !== 'number' || nowSec > payload.exp + 30) {
    throw new Error('Token expired');
  }
  if (typeof payload.iat === 'number' && payload.iat > nowSec + 300) {
    throw new Error('Token issued in the future');
  }
  if (payload.aud !== projectId) {
    throw new Error('Token audience mismatch');
  }
  const expectedIss = `https://securetoken.google.com/${projectId}`;
  if (payload.iss !== expectedIss) {
    throw new Error('Token issuer mismatch');
  }
  const uid = payload.user_id || payload.sub;
  if (!uid || typeof uid !== 'string' || uid.length > 128) {
    throw new Error('Token missing valid UID');
  }

  let keyMap = jwksOverride || await getGoogleJwks(false);
  let verifyKey = keyMap.get(header.kid);
  if (!verifyKey && !jwksOverride) {
    keyMap = await getGoogleJwks(true);
    verifyKey = keyMap.get(header.kid);
  }
  if (!verifyKey) throw new Error('Unknown signing key');

  const signingInput = new TextEncoder().encode(`${parts[0]}.${parts[1]}`);
  const sigBytes = base64UrlToBytes(parts[2]);
  const valid = await crypto.subtle.verify(
    'RSASSA-PKCS1-v1_5',
    verifyKey,
    sigBytes,
    signingInput
  );
  if (!valid) throw new Error('Invalid token signature');

  return { ...payload, uid };
}

/**
 * Verify Firebase ID token cryptographically AND fetch user Firestore doc / role.
 * Matches original verifyToken return shape: { ok, uid, role, badge, displayName, email, gender, createdAt, err }
 */
export async function verifyToken(token, requiredRoles = null, env = {}, opts = {}) {
  let payload;
  try {
    payload = await verifyFirebaseIdToken(token, env, opts);
  } catch (e) {
    return { ok: false, err: e.message || 'Invalid token' };
  }

  const uid = payload.uid;
  const baseUrl = fsBase(env);
  const url = `${baseUrl}/users/${encodeURIComponent(uid)}`;

  let res;
  try {
    res = await fetch(url, {
      headers: { Authorization: `Bearer ${token}` },
      signal: AbortSignal.timeout(8000),
    });
  } catch {
    return { ok: false, err: 'Network error' };
  }

  if (res.status === 401 || res.status === 403) {
    return { ok: false, err: 'Auth failed' };
  }
  if (!res.ok) {
    return { ok: false, err: `Firestore error ${res.status}` };
  }

  const data = await res.json();
  const f = data.fields || {};
  const role = resolveUserRole(f.role?.stringValue, f.badge?.stringValue);

  if (requiredRoles && !requiredRoles.includes(role)) {
    return { ok: false, err: 'Access denied' };
  }

  return {
    ok: true,
    uid,
    role,
    badge:       f.badge?.stringValue       || null,
    displayName: f.displayName?.stringValue || '',
    email:       f.email?.stringValue       || payload.email || '',
    gender:      f.gender?.stringValue      || 'male',
    createdAt:   f.createdAt?.stringValue   || f.createdAt?.timestampValue || null,
  };
}

export function resolveUserRole(rawRoleVal, rawBadgeVal) {
  const rawRole = String(rawRoleVal || 'user').toLowerCase().trim();
  const rawBadge = String(rawBadgeVal || '').toLowerCase().trim();

  const ROLE_RANK = { guest: 0, user: 1, rj: 2, moderator: 3, admin: 4, owner: 5 };
  const mapRole = (r) => {
    if (r === 'owner' || r === 'superowner' || r === 'godfather') return 'owner';
    if (r === 'admin' || r === 'high_council' || r === 'high council') return 'admin';
    if (r === 'moderator' || r === 'mod' || r === 'guardian') return 'moderator';
    if (r === 'rj' || r === 'verified_rj' || r === 'radio_jockey') return 'rj';
    if (r === 'guest') return 'guest';
    return 'user';
  };
  const mapBadge = (b) => {
    if (b === 'the_olympian' || b === 'godfather') return 'owner';
    if (b === 'titans' || b === 'high_council' || b === 'high council') return 'admin';
    if (b === 'spartans' || b === 'guardian') return 'moderator';
    if (b === 'rj' || b === 'verified_rj' || b === 'radio_jockey') return 'rj';
    return null;
  };
  const rNorm = mapRole(rawRole);
  const bNorm = mapBadge(rawBadge);
  return (bNorm && (ROLE_RANK[bNorm] || 0) > (ROLE_RANK[rNorm] || 0)) ? bNorm : rNorm;
}

// ── Service Account OAuth2 Access Token (replaces firebase-admin cert auth) ───

export async function getServiceAccountToken(env = {}) {
  const clientEmail = env.FIREBASE_CLIENT_EMAIL;
  const privateKey = env.FIREBASE_PRIVATE_KEY;
  if (!clientEmail || !privateKey) {
    throw new Error('Firebase Service Account credentials missing (FIREBASE_CLIENT_EMAIL / FIREBASE_PRIVATE_KEY)');
  }

  const cached = _saTokenCache.get(clientEmail);
  const nowSec = Math.floor(Date.now() / 1000);
  if (cached && cached.expiresAt > nowSec + 60) {
    return cached.token;
  }

  const assertion = await signRs256Jwt({
    payload: {
      iss: clientEmail,
      scope: 'https://www.googleapis.com/auth/datastore https://www.googleapis.com/auth/identitytoolkit https://www.googleapis.com/auth/firebase',
      aud: OAUTH_TOKEN_URL,
      iat: nowSec,
      exp: nowSec + 3600,
    },
    privateKeyPem: privateKey,
  });

  const body = new URLSearchParams({
    grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer',
    assertion,
  });

  const res = await fetch(OAUTH_TOKEN_URL, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: body.toString(),
    signal: AbortSignal.timeout(8000),
  });

  if (!res.ok) {
    const text = await res.text().catch(() => '');
    throw new Error(`Google OAuth token exchange failed (${res.status}): ${text.slice(0, 200)}`);
  }

  const data = await res.json();
  _saTokenCache.set(clientEmail, {
    token: data.access_token,
    expiresAt: nowSec + Number(data.expires_in || 3500),
  });
  return data.access_token;
}

export async function getOptionalServiceAccountToken(env = {}) {
  if (!hasServiceAccount(env)) return null;
  return getServiceAccountToken(env);
}

// ── Identity Toolkit Admin Helpers (replaces admin.auth()) ─────────────────────

export async function lookupUserByEmail(email, env = {}) {
  const projectId = getProjectId(env);
  const saToken = await getServiceAccountToken(env);
  const res = await fetch(`${ID_TOOLKIT_BASE}/projects/${projectId}/accounts:lookup`, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${saToken}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({ email: [email] }),
    signal: AbortSignal.timeout(8000),
  });

  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw new Error(data.error?.message || `accounts:lookup failed (${res.status})`);
  }
  return Array.isArray(data.users) && data.users.length > 0 ? data.users[0] : null;
}

export async function generateOobLink({ requestType, email, continueUrl = null }, env = {}) {
  const projectId = getProjectId(env);
  const saToken = await getServiceAccountToken(env);
  const payload = {
    requestType,
    email,
    returnOobLink: true,
    ...(continueUrl ? { continueUrl } : {}),
  };

  const res = await fetch(`${ID_TOOLKIT_BASE}/projects/${projectId}/accounts:sendOobCode`, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${saToken}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify(payload),
    signal: AbortSignal.timeout(8000),
  });

  const data = await res.json().catch(() => ({}));
  if (!res.ok || !data.oobLink) {
    throw new Error(data.error?.message || `sendOobCode failed (${res.status})`);
  }
  return data.oobLink;
}

// ── Firestore Value Conversion & REST Operations ───────────────────────────────

export function objectToFirestoreFields(obj) {
  const fields = {};
  for (const [k, v] of Object.entries(obj)) {
    fields[k] = jsToFirestoreValue(v);
  }
  return fields;
}

export function jsToFirestoreValue(v) {
  if (v === null || v === undefined) return { nullValue: null };
  if (typeof v === 'boolean') return { booleanValue: v };
  if (typeof v === 'number') {
    return Number.isInteger(v) ? { integerValue: String(v) } : { doubleValue: v };
  }
  if (typeof v === 'string') return { stringValue: v };
  if (v instanceof Date) return { timestampValue: v.toISOString() };
  if (v?.__serverTimestamp) return { timestampValue: new Date().toISOString() };
  if (Array.isArray(v)) {
    return { arrayValue: { values: v.map(jsToFirestoreValue) } };
  }
  if (typeof v === 'object') {
    return { mapValue: { fields: objectToFirestoreFields(v) } };
  }
  return { nullValue: null };
}

export function firestoreValueToJs(v) {
  if (!v || typeof v !== 'object') return null;
  if ('nullValue' in v) return null;
  if ('booleanValue' in v) return v.booleanValue;
  if ('integerValue' in v) return Number(v.integerValue);
  if ('doubleValue' in v) return v.doubleValue;
  if ('stringValue' in v) return v.stringValue;
  if ('timestampValue' in v) return v.timestampValue;
  if ('arrayValue' in v) return (v.arrayValue.values || []).map(firestoreValueToJs);
  if ('mapValue' in v) {
    const out = {};
    for (const [k, val] of Object.entries(v.mapValue.fields || {})) {
      out[k] = firestoreValueToJs(val);
    }
    return out;
  }
  return null;
}

export function firestoreDocToObject(doc) {
  if (!doc?.fields) return null;
  const obj = {};
  for (const [k, v] of Object.entries(doc.fields)) {
    obj[k] = firestoreValueToJs(v);
  }
  if (doc.name) {
    obj._id = doc.name.split('/').pop();
    obj._name = doc.name;
  }
  return obj;
}

export async function fsGet(path, authToken, env = {}) {
  const url = `${fsBase(env)}/${path}`;
  const res = await fetch(url, {
    headers: authToken ? { Authorization: `Bearer ${authToken}` } : {},
    signal: AbortSignal.timeout(8000),
  });
  if (res.status === 404) return null;
  if (!res.ok) throw new Error(`Firestore GET ${path} -> ${res.status}`);
  return firestoreDocToObject(await res.json());
}

export async function fsSet(path, data, authToken, env = {}, transaction = null) {
  const body = { fields: objectToFirestoreFields(data) };
  if (transaction) {
    // Inside transaction commit
    return {
      update: {
        name: `projects/${getProjectId(env)}/databases/(default)/documents/${path}`,
        fields: body.fields,
      },
    };
  }
  const url = `${fsBase(env)}/${path}`;
  const res = await fetch(url, {
    method: 'PATCH',
    headers: {
      Authorization: `Bearer ${authToken}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(10000),
  });
  if (!res.ok) {
    const err = await res.text();
    throw new Error(`Firestore SET ${path} -> ${res.status}: ${err}`);
  }
  return res.json();
}

export async function fsPatch(path, fields, authToken, env = {}) {
  const fsFields = {};
  const maskParams = [];
  for (const [k, v] of Object.entries(fields)) {
    maskParams.push(`updateMask.fieldPaths=${encodeURIComponent(k)}`);
    // Handle dotted keys for nested map updates (e.g. 'mutedInfo.isMuted')
    if (k.includes('.')) {
      const parts = k.split('.');
      let cur = fsFields;
      for (let i = 0; i < parts.length - 1; i++) {
        if (!cur[parts[i]]) cur[parts[i]] = { mapValue: { fields: {} } };
        cur = cur[parts[i]].mapValue.fields;
      }
      cur[parts[parts.length - 1]] = jsToFirestoreValue(v);
    } else {
      fsFields[k] = jsToFirestoreValue(v);
    }
  }
  const url = `${fsBase(env)}/${path}?${maskParams.join('&')}`;
  const res = await fetch(url, {
    method: 'PATCH',
    headers: {
      Authorization: `Bearer ${authToken}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({ fields: fsFields }),
    signal: AbortSignal.timeout(10000),
  });
  if (!res.ok) {
    const err = await res.text();
    throw new Error(`Firestore PATCH ${path} -> ${res.status}: ${err}`);
  }
  return res.json();
}

export async function fsAdd(collectionPath, fields, authToken, env = {}) {
  const url = `${fsBase(env)}/${collectionPath}`;
  const res = await fetch(url, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${authToken}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({ fields: objectToFirestoreFields(fields) }),
    signal: AbortSignal.timeout(10000),
  });
  if (!res.ok) {
    const err = await res.text();
    throw new Error(`Firestore ADD ${collectionPath} -> ${res.status}: ${err}`);
  }
  const doc = await res.json();
  return { id: doc.name?.split('/').pop() || '', ...firestoreDocToObject(doc) };
}

export async function fsDelete(path, authToken, env = {}) {
  const url = `${fsBase(env)}/${path}`;
  const res = await fetch(url, {
    method: 'DELETE',
    headers: { Authorization: `Bearer ${authToken}` },
    signal: AbortSignal.timeout(8000),
  });
  if (!res.ok && res.status !== 404) {
    const err = await res.text();
    throw new Error(`Firestore DELETE ${path} -> ${res.status}: ${err}`);
  }
}

export async function fsRunQuery(structuredQuery, authToken, env = {}, parentRelPath = '') {
  const base = fsBase(env);
  const url = parentRelPath
    ? `${base}/${parentRelPath}:runQuery`
    : `${base}:runQuery`;

  const res = await fetch(url, {
    method: 'POST',
    headers: {
      ...(authToken ? { Authorization: `Bearer ${authToken}` } : {}),
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({ structuredQuery }),
    signal: AbortSignal.timeout(12000),
  });
  if (!res.ok) {
    const err = await res.text();
    throw new Error(`Firestore runQuery -> ${res.status}: ${err}`);
  }
  const rows = await res.json();
  const docs = [];
  for (const row of rows || []) {
    if (row.document) {
      docs.push(firestoreDocToObject(row.document));
    }
  }
  return docs;
}

export async function fsCountCollection(collectionId, authToken, env = {}) {
  const url = `${fsBase(env)}:runAggregationQuery`;
  const res = await fetch(url, {
    method: 'POST',
    headers: {
      ...(authToken ? { Authorization: `Bearer ${authToken}` } : {}),
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      structuredAggregationQuery: {
        aggregations: [{ alias: 'total', count: {} }],
        structuredQuery: { from: [{ collectionId }] },
      },
    }),
    signal: AbortSignal.timeout(6000),
  });
  if (res.ok) {
    const rows = await res.json();
    const val = rows?.[0]?.result?.aggregateFields?.total?.integerValue;
    if (val !== undefined) return Number(val);
  }
  return null;
}

export async function fsCommitWrites(writes, authToken, env = {}) {
  if (!writes.length) return;
  const url = `${fsBase(env)}:commit`;
  const res = await fetch(url, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${authToken}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({ writes }),
    signal: AbortSignal.timeout(12000),
  });
  if (!res.ok) {
    const err = await res.text();
    throw new Error(`Firestore commit -> ${res.status}: ${err}`);
  }
  return res.json();
}

export function buildFirestoreUpdateWrite(fullDocName, fields) {
  const fsFields = {};
  const fieldPaths = [];
  for (const [k, v] of Object.entries(fields)) {
    fieldPaths.push(k);
    if (k.includes('.')) {
      const parts = k.split('.');
      let cur = fsFields;
      for (let i = 0; i < parts.length - 1; i++) {
        if (!cur[parts[i]]) cur[parts[i]] = { mapValue: { fields: {} } };
        cur = cur[parts[i]].mapValue.fields;
      }
      cur[parts[parts.length - 1]] = jsToFirestoreValue(v);
    } else {
      fsFields[k] = jsToFirestoreValue(v);
    }
  }
  return {
    update: { name: fullDocName, fields: fsFields },
    updateMask: { fieldPaths },
  };
}

export async function fsRunTransaction(env, fn, authToken = null) {
  const token = authToken || await getServiceAccountToken(env);
  const base = fsBase(env);
  const projectId = getProjectId(env);

  const beginRes = await fetch(`${base}:beginTransaction`, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${token}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({ options: { readWrite: {} } }),
    signal: AbortSignal.timeout(8000),
  });
  if (!beginRes.ok) {
    const text = await beginRes.text();
    throw new Error(`beginTransaction -> ${beginRes.status}: ${text}`);
  }
  const { transaction } = await beginRes.json();

  const txn = {
    async get(relPath) {
      const res = await fetch(`${base}/${relPath}?transaction=${encodeURIComponent(transaction)}`, {
        headers: { Authorization: `Bearer ${token}` },
        signal: AbortSignal.timeout(8000),
      });
      if (res.status === 404) return null;
      if (!res.ok) throw new Error(`txn get ${relPath} -> ${res.status}`);
      return firestoreDocToObject(await res.json());
    },
    docName(relPath) {
      return `projects/${projectId}/databases/(default)/documents/${relPath}`;
    },
    writes: [],
    set(relPath, data) {
      this.writes.push({
        update: {
          name: this.docName(relPath),
          fields: objectToFirestoreFields(data),
        },
      });
    },
    update(relPath, fields) {
      this.writes.push(buildFirestoreUpdateWrite(this.docName(relPath), fields));
    },
    delete(relPath) {
      this.writes.push({ delete: this.docName(relPath) });
    },
  };

  const result = await fn(txn);

  if (txn.writes.length > 0) {
    const commitRes = await fetch(`${base}:commit`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${token}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ transaction, writes: txn.writes }),
      signal: AbortSignal.timeout(10000),
    });
    if (!commitRes.ok) {
      const text = await commitRes.text();
      throw new Error(`commit -> ${commitRes.status}: ${text}`);
    }
  } else {
    // Rollback read-only aborted transaction cleanly
    await fetch(`${base}:rollback`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${token}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ transaction }),
      signal: AbortSignal.timeout(5000),
    }).catch(() => {});
  }

  return result;
}

// ── Rate limiting (Firestore-backed with in-memory fallback) ───────────────────

export function rateLimitCheck(key, maxRequests, windowMs) {
  const now = Date.now();
  const entry = memRateLimits.get(key) || { count: 0, start: now };
  if (now - entry.start > windowMs) {
    memRateLimits.set(key, { count: 1, start: now });
    return { ok: true };
  }
  if (entry.count >= maxRequests) {
    return { ok: false, retryAfter: Math.ceil((entry.start + windowMs - now) / 1000) };
  }
  entry.count++;
  memRateLimits.set(key, entry);
  return { ok: true };
}

export async function firestoreRateLimitCheck(key, maxRequests, windowMs, env = {}) {
  try {
    if (!hasServiceAccount(env)) {
      return rateLimitCheck(key, maxRequests, windowMs);
    }
    const docId = key.replace(/[:/\s]/g, '_').slice(0, 1500);
    const now = Date.now();

    return await fsRunTransaction(env, async (txn) => {
      const data = await txn.get(`_rateLimits/${docId}`);
      if (!data || now > Number(data.resetAt || 0)) {
        txn.set(`_rateLimits/${docId}`, { count: 1, resetAt: now + windowMs });
        return { ok: true };
      }
      if (Number(data.count || 0) >= maxRequests) {
        return { ok: false, retryAfter: Math.ceil((Number(data.resetAt) - now) / 1000) };
      }
      txn.update(`_rateLimits/${docId}`, { count: Number(data.count) + 1 });
      return { ok: true };
    });
  } catch (e) {
    console.warn('[firestoreRateLimitCheck] Firestore unavailable, using in-memory fallback:', e.message);
    return rateLimitCheck(key, maxRequests, windowMs);
  }
}
