// Cloudflare Pages Function: /api/ip-geo
// Authenticated server-side IP Geolocation via Abstract API with ip-api fallback.

import { buildCorsHeaders, emptyResponse, extractBearerToken, jsonResponse } from '../../cf-lib/http.js';
import { verifyToken } from '../../cf-lib/firebaseWorkers.js';

const IPv4_RE = /^(?:(?:25[0-5]|2[0-4]\d|[01]?\d\d?)\.){3}(?:25[0-5]|2[0-4]\d|[01]?\d\d?)$/;
const IPv6_RE = /^[0-9a-fA-F:]+$/;

async function fallbackGeo(ip, cors) {
  if (!IPv4_RE.test(ip)) return jsonResponse({ ip, _error: 'geo_unavailable_ipv6' }, 200, cors);
  try {
    const fb = await fetch(
      `http://ip-api.com/json/${encodeURIComponent(ip)}?fields=status,country,countryCode,regionName,city,lat,lon,timezone,isp,org,as`,
      { signal: AbortSignal.timeout(5000) }
    );
    if (fb.ok) {
      const fd = await fb.json();
      if (fd.status === 'success') {
        return jsonResponse({
          ip,
          country:         fd.country     || null,
          country_code:    fd.countryCode || null,
          region:          fd.regionName  || null,
          city:            fd.city        || null,
          lat:             fd.lat         ?? null,
          lon:             fd.lon         ?? null,
          timezone:        fd.timezone    || null,
          isp:             fd.isp         || null,
          asn:             fd.as          || null,
          organization:    fd.org         || null,
          connection_type: null,
          _source: 'fallback',
        }, 200, cors);
      }
    }
  } catch (err) {
    console.error('[ip-geo] Fallback error:', err.message);
  }
  return jsonResponse({ ip, _error: 'geo_unavailable' }, 200, cors);
}

export async function onRequest(context) {
  const { request, env } = context;
  const cors = buildCorsHeaders(request, env, {
    methods: 'GET, OPTIONS',
    headers: 'Content-Type, Authorization',
  });

  if (request.method === 'OPTIONS') return emptyResponse(204, cors);
  if (request.method !== 'GET') return jsonResponse({ error: 'Method not allowed' }, 405, cors);

  const token = extractBearerToken(request);
  if (!token) {
    return jsonResponse({ error: 'Unauthorized — Bearer token required' }, 401, cors);
  }

  try {
    const auth = await verifyToken(token, null, env);
    if (!auth.ok) {
      return jsonResponse({ error: 'Forbidden', detail: auth.err }, 403, cors);
    }
  } catch (e) {
    return jsonResponse({ error: 'Auth check failed', detail: e.message }, 500, cors);
  }

  const ip = (new URL(request.url).searchParams.get('ip') || '').trim();
  const isIPv4 = IPv4_RE.test(ip);
  const isIPv6 = !isIPv4 && IPv6_RE.test(ip) && ip.includes(':');
  if (!ip || (!isIPv4 && !isIPv6)) {
    return jsonResponse({ error: 'Valid IP address required as ?ip= param' }, 400, cors);
  }

  const apiKey = env.ABSTRACT_API_KEY;
  if (!apiKey) {
    return fallbackGeo(ip, cors);
  }

  try {
    const url =
      `https://ipgeolocation.abstractapi.com/v1/` +
      `?api_key=${encodeURIComponent(apiKey)}` +
      `&ip_address=${encodeURIComponent(ip)}` +
      `&fields=ip_address,city,region,country,country_code,latitude,longitude,timezone,connection`;

    const resp = await fetch(url, { signal: AbortSignal.timeout(7000) });
    if (resp.ok) {
      const data = await resp.json();
      const conn = data.connection || {};
      return jsonResponse({
        ip,
        country:         data.country      || null,
        country_code:    data.country_code || null,
        region:          data.region       || null,
        city:            data.city         || null,
        lat:             data.latitude     ?? null,
        lon:             data.longitude    ?? null,
        timezone:        data.timezone?.name || null,
        isp:             conn.isp_name || conn.isp || null,
        asn:             conn.autonomous_system_number || null,
        organization:    conn.autonomous_system_organization || conn.organization || null,
        connection_type: conn.connection_type || null,
        _source: 'abstract',
      }, 200, cors);
    }
  } catch (err) {
    console.error('[ip-geo] Abstract API error:', err.message);
  }

  return fallbackGeo(ip, cors);
}
