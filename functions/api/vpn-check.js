// Cloudflare Pages Function: /api/vpn-check
// Server-side VPN / Proxy / Tor / Datacenter detection via Abstract API + ip-api fallback + Firestore securityLogs.

import { buildCorsHeaders, emptyResponse, jsonResponse, parseJsonBody } from '../../cf-lib/http.js';
import { getOptionalServiceAccountToken, fsAdd } from '../../cf-lib/firebaseWorkers.js';

const IPv4_RE = /^(?:(?:25[0-5]|2[0-4]\d|[01]?\d\d?)\.){3}(?:25[0-5]|2[0-4]\d|[01]?\d\d?)$/;

const DATACENTER_ORG_KEYWORDS = [
  'amazon', 'aws', 'azure', 'google cloud', 'digitalocean', 'linode', 'vultr',
  'ovh', 'hetzner', 'cloudflare', 'fastly', 'akamai', 'cloudfront',
  'hosting', 'datacenter', 'data center', 'server', 'vps', 'colocation',
  'leaseweb', 'choopa', 'psychz', 'quadranet', 'multacom', 'tzulo',
  'servermania', 'serverius', 'nlayer', 'hostwinds', 'racknerd',
  'microsoft azure', 'ibm cloud', 'oracle cloud', 'alibaba',
];

function failOpen(cors, extra = {}) {
  return jsonResponse({ allowed: true, blocked: false, ...extra }, 200, cors);
}

export async function onRequest(context) {
  const { request, env } = context;
  const cors = buildCorsHeaders(request, env, { methods: 'GET, POST, OPTIONS', headers: 'Content-Type' });

  if (request.method === 'OPTIONS') return emptyResponse(204, cors);

  let ip = '';
  let ctx = {};

  if (request.method === 'POST') {
    let body;
    try {
      body = await parseJsonBody(request);
    } catch {
      return jsonResponse({ error: 'Invalid JSON body' }, 400, cors);
    }
    ip = (body.ip || '').trim();
    ctx = {
      uid:        body.uid        || null,
      email:      body.email      || null,
      username:   body.username   || null,
      userAgent:  body.userAgent  || null,
      platform:   body.platform   || null,
      browser:    body.browser    || null,
      deviceType: body.deviceType || null,
    };
  } else if (request.method === 'GET') {
    ip = (new URL(request.url).searchParams.get('ip') || '').trim();
  } else {
    return jsonResponse({ error: 'Method not allowed' }, 405, cors);
  }

  if (!ip || !IPv4_RE.test(ip)) {
    return jsonResponse({ error: 'Valid IPv4 required' }, 400, cors);
  }

  const apiKey = env.ABSTRACT_API_KEY;
  if (!apiKey) {
    return failOpen(cors, { _skipped: 'no_api_key' });
  }

  let detection = { is_vpn: false, is_proxy: false, is_tor: false, is_relay: false, is_hosting: false };
  let geoData = {};

  try {
    const url =
      `https://ipgeolocation.abstractapi.com/v1/` +
      `?api_key=${encodeURIComponent(apiKey)}` +
      `&ip_address=${encodeURIComponent(ip)}` +
      `&fields=ip_address,city,region,country,country_code,latitude,longitude,timezone,connection,security`;

    const resp = await fetch(url, { signal: AbortSignal.timeout(7000) });

    if (resp.ok) {
      const data = await resp.json();
      const sec = data.security || {};
      const conn = data.connection || {};

      const connType = (conn.connection_type || '').toLowerCase();
      const orgName = ((conn.autonomous_system_organization || conn.organization || '') + ' ' + (conn.isp || '')).toLowerCase();

      const isHostingFromConnType = connType.includes('hosting') || connType.includes('datacenter') || connType.includes('data center');
      const isHostingFromOrg = DATACENTER_ORG_KEYWORDS.some(kw => orgName.includes(kw));
      const isHostingFromSecurity = !!(sec.is_datacenter || sec.is_hosting || sec.is_data_center);

      detection = {
        is_vpn: !!sec.is_vpn,
        is_proxy: !!sec.is_proxy,
        is_tor: !!sec.is_tor,
        is_relay: !!sec.is_relay,
        is_hosting: isHostingFromSecurity || isHostingFromConnType || isHostingFromOrg,
        _source: 'abstract',
      };

      geoData = {
        ip,
        country:         data.country || null,
        country_code:    data.country_code || null,
        region:          data.region || null,
        city:            data.city || null,
        lat:             data.latitude ?? null,
        lon:             data.longitude ?? null,
        timezone:        data.timezone?.name || null,
        isp:             conn.isp_name || conn.isp || null,
        asn:             conn.autonomous_system_number || null,
        organization:    conn.autonomous_system_organization || conn.organization || null,
        connection_type: conn.connection_type || null,
        risk_score:      sec.score ?? null,
      };
    } else {
      const fb = await fetch(
        `http://ip-api.com/json/${encodeURIComponent(ip)}?fields=status,message,country,countryCode,regionName,city,timezone,isp,org,as,proxy,hosting`,
        { signal: AbortSignal.timeout(5000) }
      );
      if (fb.ok) {
        const fd = await fb.json();
        if (fd.status === 'success') {
          detection = {
            is_vpn: !!fd.proxy,
            is_proxy: !!fd.proxy,
            is_tor: false,
            is_relay: false,
            is_hosting: !!fd.hosting,
            _source: 'fallback',
          };
          geoData = {
            ip,
            country: fd.country || null,
            country_code: fd.countryCode || null,
            region: fd.regionName || null,
            city: fd.city || null,
            timezone: fd.timezone || null,
            isp: fd.isp || null,
            asn: fd.as || null,
            organization: fd.org || null,
            connection_type: null,
            risk_score: null,
          };
        }
      }
      if (!detection._source) {
        return failOpen(cors, { _error: 'upstream_failed' });
      }
    }
  } catch (err) {
    console.error('[vpn-check] Network error:', err.message);
    return failOpen(cors, { _error: err.message });
  }

  const isBlocked =
    detection.is_vpn ||
    detection.is_proxy ||
    detection.is_tor ||
    detection.is_relay ||
    detection.is_hosting;

  const reason = [
    detection.is_vpn     && 'VPN',
    detection.is_proxy   && 'Proxy',
    detection.is_tor     && 'Tor',
    detection.is_relay   && 'Relay',
    detection.is_hosting && 'Datacenter/Hosting',
  ].filter(Boolean).join(', ') || 'Clean IP';

  if (isBlocked && request.method === 'POST') {
    try {
      const saToken = await getOptionalServiceAccountToken(env);
      if (saToken) {
        await fsAdd('securityLogs', {
          type: 'vpn_block',
          timestamp: { __serverTimestamp: true },
          reason,
          uid: ctx.uid,
          email: ctx.email,
          username: ctx.username,
          userAgent: ctx.userAgent,
          platform: ctx.platform,
          browser: ctx.browser,
          deviceType: ctx.deviceType,
          ...geoData,
          is_vpn: detection.is_vpn,
          is_proxy: detection.is_proxy,
          is_tor: detection.is_tor,
          is_relay: detection.is_relay,
          is_hosting: detection.is_hosting,
          source: detection._source,
        }, saToken, env);
      }
    } catch (logErr) {
      console.error('[vpn-check] Firestore log failed:', logErr.message);
    }
  }

  return jsonResponse({
    allowed: !isBlocked,
    blocked: isBlocked,
    reason,
    ...detection,
    ...geoData,
  }, 200, cors);
}
