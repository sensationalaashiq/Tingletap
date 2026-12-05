// Cloudflare Pages Function: /api/submitRJApplication
// Verifies token, confirms R2 recordings exist, gathers IP/geo metadata, writes rjApplications/{uid}.

import { buildCorsHeaders, emptyResponse, extractBearerToken, getClientIP, jsonResponse, parseJsonBody } from '../../cf-lib/http.js';
import { verifyToken, getOptionalServiceAccountToken, fsGet, fsSet } from '../../cf-lib/firebaseWorkers.js';
import { objectExists } from '../../cf-lib/r2Workers.js';

const IPv4_RE = /^(?:(?:25[0-5]|2[0-4]\d|[01]?\d\d?)\.){3}(?:25[0-5]|2[0-4]\d|[01]?\d\d?)$/;

async function fetchGeoInfo(ip, env) {
  const abstractKey = env.ABSTRACT_API_KEY;
  if (abstractKey) {
    try {
      const url =
        `https://ipgeolocation.abstractapi.com/v1/?api_key=${encodeURIComponent(abstractKey)}` +
        `&ip_address=${encodeURIComponent(ip)}&fields=ip_address,city,region,country,timezone,connection`;
      const res = await fetch(url, { signal: AbortSignal.timeout(7000) });
      if (res.ok) {
        const d = await res.json();
        const conn = d.connection || {};
        return {
          country:  d.country || '',
          region:   d.region || '',
          city:     d.city || '',
          timezone: d.timezone?.name || '',
          isp:      conn.isp_name || conn.isp || '',
          asn:      conn.autonomous_system_number ? String(conn.autonomous_system_number) : '',
        };
      }
    } catch {}
  }

  if (!IPv4_RE.test(ip)) return {};
  try {
    const res = await fetch(
      `https://ip-api.com/json/${encodeURIComponent(ip)}?fields=status,country,regionName,city,timezone,isp,org,as`,
      { signal: AbortSignal.timeout(5000) }
    );
    if (!res.ok) return {};
    const d = await res.json();
    if (d.status !== 'success') return {};
    return {
      country:  d.country || '',
      region:   d.regionName || '',
      city:     d.city || '',
      timezone: d.timezone || '',
      isp:      d.isp || '',
      asn:      d.as || '',
    };
  } catch {
    return {};
  }
}

function ownsRJKey(key, uid) {
  return key.startsWith(`rj/${uid}/`) || key.startsWith(`rj-verifications/${uid}/`);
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

  const {
    introKey, songKey, welcomeKey,
    username, displayName, email, gender,
    browser, platform, device, userAgent,
  } = body;

  if (!introKey || !songKey || !welcomeKey) {
    return jsonResponse({ error: 'All three recordings (intro, song, welcome) are required' }, 400, cors);
  }

  const user = await verifyToken(token, null, env);
  if (!user.ok) return jsonResponse({ error: user.err }, 401, cors);
  if (user.role === 'guest') return jsonResponse({ error: 'Registered accounts only' }, 403, cors);

  const saToken = await getOptionalServiceAccountToken(env).catch(() => null);
  const authToken = saToken || token;

  const existing = await fsGet(`rjApplications/${user.uid}`, authToken, env).catch(() => null);
  if (existing) {
    const isExpired = existing.expiresAt && new Date(existing.expiresAt) < new Date();
    if (existing.status === 'pending' && !isExpired) {
      return jsonResponse({ error: 'You already have a pending RJ application. Please wait for review.' }, 409, cors);
    }
    if (existing.status === 'approved') {
      return jsonResponse({ error: 'You are already a verified RJ.' }, 409, cors);
    }
  }

  for (const [label, key] of [['intro', introKey], ['song', songKey], ['welcome', welcomeKey]]) {
    if (!ownsRJKey(key, user.uid)) {
      return jsonResponse({ error: `Invalid ${label} key: key does not belong to this user.` }, 403, cors);
    }
  }

  try {
    const [introOk, songOk, welcomeOk] = await Promise.all([
      objectExists(introKey, env),
      objectExists(songKey, env),
      objectExists(welcomeKey, env),
    ]);
    if (!introOk)   return jsonResponse({ error: 'Funny Introduction file not found in storage. Please re-record.' }, 422, cors);
    if (!songOk)    return jsonResponse({ error: 'Song file not found in storage. Please re-record.' }, 422, cors);
    if (!welcomeOk) return jsonResponse({ error: 'Welcome Message file not found in storage. Please re-record.' }, 422, cors);
  } catch (e) {
    console.error('[submitRJApplication] R2 check error:', e.message);
    return jsonResponse({ error: 'Storage verification failed' }, 503, cors);
  }

  const ip = getClientIP(request);
  const geo = await fetchGeoInfo(ip, env);

  const now = new Date();
  const expiry = new Date(Date.now() + 48 * 60 * 60 * 1000);

  const docData = {
    uid: user.uid,
    username: username || '',
    displayName: displayName || user.displayName || '',
    email: email || user.email || '',
    gender: gender || '',
    status: 'pending',
    introKey,
    songKey,
    welcomeKey,
    ipAddress: ip,
    country: geo.country || '',
    region: geo.region || '',
    city: geo.city || '',
    timezone: geo.timezone || '',
    isp: geo.isp || '',
    asn: geo.asn || '',
    browser: browser || '',
    platform: platform || '',
    device: device || '',
    userAgent: userAgent || '',
    submittedAt: now,
    expiresAt: expiry,
    reviewedAt: null,
    reviewNotes: '',
    reviewedBy: '',
    reapplyEligibleAt: null,
  };

  try {
    await fsSet(`rjApplications/${user.uid}`, docData, authToken, env);
  } catch (e) {
    console.error('[submitRJApplication] Firestore error:', e.message);
    return jsonResponse({ error: 'Failed to submit application. Please try again.' }, 500, cors);
  }

  return jsonResponse({ success: true, message: 'RJ application submitted successfully. You will be notified after review.' }, 200, cors);
}
