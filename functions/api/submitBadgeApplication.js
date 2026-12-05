// Cloudflare Pages Function: /api/submitBadgeApplication
// Verifies token, confirms R2 objects exist, gathers IP/geo metadata, writes badgeApplications/{uid}.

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

async function checkVPN(ip, env) {
  try {
    const apiKey = env.VPNAPI_KEY;
    if (!apiKey) return { vpn: false, proxy: false, tor: false, hosting: false };
    const res = await fetch(`https://vpnapi.io/api/${encodeURIComponent(ip)}?key=${encodeURIComponent(apiKey)}`, {
      signal: AbortSignal.timeout(5000),
    });
    if (!res.ok) return { vpn: false, proxy: false, tor: false, hosting: false };
    const d = await res.json();
    return {
      vpn:     d.security?.vpn ?? false,
      proxy:   d.security?.proxy ?? false,
      tor:     d.security?.tor ?? false,
      hosting: d.security?.hosting ?? false,
    };
  } catch {
    return { vpn: false, proxy: false, tor: false, hosting: false };
  }
}

function ownsKey(key, uid) {
  return key.startsWith(`badge/${uid}/`) || key.startsWith(`verifications/${uid}/`);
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
    gender, videoKey, audioKey,
    livenessPassed, challengeResults,
    username, displayName, email,
    accountAge, browser, platform, device, userAgent,
  } = body;

  if (!gender || !['male', 'female'].includes(gender)) return jsonResponse({ error: 'Invalid gender' }, 400, cors);
  if (!videoKey && gender === 'female') return jsonResponse({ error: 'videoKey required for female applicants' }, 400, cors);
  if (gender === 'female' && !livenessPassed) return jsonResponse({ error: 'Liveness verification required for female applicants' }, 400, cors);

  const user = await verifyToken(token, null, env);
  if (!user.ok) return jsonResponse({ error: user.err }, 401, cors);
  if (user.role === 'guest') return jsonResponse({ error: 'Registered accounts only' }, 403, cors);

  const saToken = await getOptionalServiceAccountToken(env).catch(() => null);
  const authToken = saToken || token;

  const existing = await fsGet(`badgeApplications/${user.uid}`, authToken, env).catch(() => null);
  if (existing) {
    const isExpired = existing.expiresAt && new Date(existing.expiresAt) < new Date();
    if (existing.status === 'pending' && !isExpired) {
      return jsonResponse({ error: 'You already have a pending application. Please wait for review.' }, 409, cors);
    }
    if (existing.status === 'approved') {
      return jsonResponse({ error: 'Your badge has already been approved.' }, 409, cors);
    }
  }

  if (videoKey && !ownsKey(videoKey, user.uid)) {
    return jsonResponse({ error: 'Invalid video key: key does not belong to this user.' }, 403, cors);
  }
  if (audioKey && !ownsKey(audioKey, user.uid)) {
    return jsonResponse({ error: 'Invalid audio key: key does not belong to this user.' }, 403, cors);
  }

  if (gender === 'female') {
    try {
      const videoOk = await objectExists(videoKey, env);
      if (!videoOk) return jsonResponse({ error: 'Video file not found in storage. Please re-upload.' }, 422, cors);
      if (audioKey) {
        const audioOk = await objectExists(audioKey, env);
        if (!audioOk) return jsonResponse({ error: 'Audio file not found in storage. Please re-upload.' }, 422, cors);
      }
    } catch (e) {
      console.error('[submitBadgeApplication] R2 check error:', e.message);
      return jsonResponse({ error: 'Storage verification failed' }, 503, cors);
    }
  }

  const ip = getClientIP(request);
  const [geo, vpnInfo] = await Promise.all([fetchGeoInfo(ip, env), checkVPN(ip, env)]);

  const now = new Date();
  const expiry = new Date(Date.now() + 48 * 60 * 60 * 1000);

  const docData = {
    uid: user.uid,
    username: username || '',
    displayName: displayName || user.displayName || '',
    email: email || user.email || '',
    gender,
    status: 'pending',
    accountAge: typeof accountAge === 'number' ? accountAge : 0,
    videoKey: videoKey || null,
    audioKey: audioKey || null,
    livenessPassed: livenessPassed === true,
    challengeResults: JSON.stringify(challengeResults || []),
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
    vpn: vpnInfo.vpn,
    proxy: vpnInfo.proxy,
    tor: vpnInfo.tor,
    hosting: vpnInfo.hosting,
    searchIndex: [username || '', email || user.email || '', user.uid, geo.country || ''].join(' ').toLowerCase().trim(),
    submittedAt: now,
    expiresAt: expiry,
    reviewedAt: null,
    reviewNotes: '',
    reviewedBy: '',
    reapplyEligibleAt: null,
  };

  try {
    await fsSet(`badgeApplications/${user.uid}`, docData, authToken, env);
  } catch (e) {
    console.error('[submitBadgeApplication] Firestore error:', e.message);
    return jsonResponse({ error: 'Failed to submit application. Please try again.' }, 500, cors);
  }

  return jsonResponse({ success: true, message: 'Application submitted successfully. You will be notified after review.' }, 200, cors);
}
