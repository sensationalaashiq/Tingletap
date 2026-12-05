// Cloudflare Pages Function: /api/post-automod-notice
// Writes a server-generated TingleBot AutoMod notice to Firestore with transactional rate-limit and burst-dedup locks.

import {
  buildCorsHeaders,
  emptyResponse,
  extractBearerToken,
  jsonResponse,
  parseJsonBody,
} from '../../cf-lib/http.js';
import {
  verifyFirebaseIdToken,
  hasServiceAccount,
  getServiceAccountToken,
  fsRunTransaction,
  fsAdd,
} from '../../cf-lib/firebaseWorkers.js';

const ALLOWED_ACTIONS = new Set([
  'warn', 'delete_warn',
  'mute_5', 'mute_30', 'mute_3h', 'mute_24h',
  'kick',
]);

const ALLOWED_VIOLATION_TYPES = new Set([
  'threat', 'doxxing', 'hate', 'scam',
  'minor_grooming', 'non_consensual',
  'spam', 'harassment', 'link', 'family_abuse',
]);

const RL_WINDOW_MS    = 5 * 60 * 1000;
const RL_CALLER_MAX   = 20;
const RL_ROOM_MAX     = 50;
const NOTICE_TTL_MS   = 60 * 1000;
const NOTICE_BURST_MS = 7 * 1000;

const sanitiseName = (raw) =>
  String(raw || 'User')
    .replace(/<[^>]*>/g, '')
    .replace(/[^\p{L}\p{N}\s._\-]/gu, '')
    .trim()
    .slice(0, 50) || 'User';

const pickVariant = (arr, seed) => {
  let h = 0;
  for (let i = 0; i < seed.length; i++) h = (Math.imul(h, 31) + seed.charCodeAt(i)) >>> 0;
  return arr[h % arr.length];
};

const VIOLATION_LABELS = {
  threat:         'Threat of violence',
  doxxing:        'Personal information / doxxing',
  hate:           'Hate speech / terrorism promotion',
  scam:           'Scam / phishing / illegal activity',
  minor_grooming: 'Minor safety / grooming',
  non_consensual: 'Non-consensual sexual content',
  spam:           'Message flooding / spam',
  harassment:     'Repeated harassment',
  link:           'Unauthorized link sharing',
  family_abuse:   'Abusive language',
};

const MUTE_DURATION_LABELS = {
  mute_5:   '5 minutes',
  mute_30:  '30 minutes',
  mute_3h:  '3 hours',
  mute_24h: '24 hours',
};

const ACTION_TO_TYPE = {
  warn:        'automod',
  delete_warn: 'automod',
  mute_5:      'muted',
  mute_30:     'muted',
  mute_3h:     'muted',
  mute_24h:    'muted',
  kick:        'kicked',
};

const buildNoticeText = (action, name, violationType) => {
  const label = VIOLATION_LABELS[violationType] || 'Community guideline violation';
  const seed = name + action;

  if (action === 'kick') {
    return pickVariant([
      `${name} was automatically removed after repeated violations.`,
      `${name} has been removed from the chat due to continued violations.`,
      `${name} was kicked by AutoMod after exceeding the violation limit.`,
    ], seed);
  }
  if (action.startsWith('mute_')) {
    const dur = MUTE_DURATION_LABELS[action] || 'some time';
    return pickVariant([
      `${name} has been muted for ${dur} — ${label}.`,
      `${name} was temporarily silenced (${dur}) due to: ${label}.`,
      `Chat muted for ${name} (${dur}). Reason: ${label}.`,
    ], seed);
  }
  if (action === 'delete_warn') {
    return pickVariant([
      `A message from ${name} was removed — ${label}. Another violation may result in a mute.`,
      `${name}'s message was deleted for: ${label}. Please review the chat rules.`,
      `Message removed (${label}). ${name}, this is a final warning before muting.`,
    ], seed);
  }
  return pickVariant([
    `Hey ${name}, let's keep the chat welcoming for everyone. ${label} is not allowed here. This is your first warning.`,
    `${name}, please mind the community guidelines. ${label} detected — first warning.`,
    `Heads up, ${name}! ${label} isn't acceptable here. Please keep it respectful.`,
  ], seed);
};

export async function onRequest(context) {
  const { request, env } = context;
  const cors = buildCorsHeaders(request, env, { methods: 'POST, OPTIONS' });

  if (request.method === 'OPTIONS') return emptyResponse(204, cors);
  if (request.method !== 'POST') return jsonResponse({ error: 'Method not allowed' }, 405, cors);

  const idToken = extractBearerToken(request);
  if (!idToken) return jsonResponse({ error: 'Unauthorized — no token' }, 401, cors);

  if (!hasServiceAccount(env)) {
    return jsonResponse({ error: 'Server configuration error' }, 503, cors);
  }

  let callerUid;
  try {
    const decoded = await verifyFirebaseIdToken(idToken, env);
    callerUid = decoded.uid;
  } catch {
    return jsonResponse({ error: 'Invalid or expired token' }, 401, cors);
  }

  let body;
  try {
    body = await parseJsonBody(request);
  } catch {
    return jsonResponse({ error: 'Invalid JSON' }, 400, cors);
  }

  const { roomId, violatorUid, violatorDisplayName, violationType, action } = body;

  if (!roomId || !violatorUid || !violatorDisplayName || !violationType || !action) {
    return jsonResponse({
      error: 'Missing required fields: roomId, violatorUid, violatorDisplayName, violationType, action',
    }, 400, cors);
  }
  if (typeof roomId !== 'string' || roomId.length > 100 || roomId.includes('/') || roomId.includes('..')) {
    return jsonResponse({ error: 'Invalid roomId' }, 400, cors);
  }
  if (typeof violatorUid !== 'string' || violatorUid.length > 128 || violatorUid.includes('/') || violatorUid.includes('..')) {
    return jsonResponse({ error: 'Invalid violatorUid' }, 400, cors);
  }
  if (!ALLOWED_ACTIONS.has(action)) {
    return jsonResponse({ error: `Invalid action: ${action}` }, 400, cors);
  }
  if (!ALLOWED_VIOLATION_TYPES.has(violationType)) {
    return jsonResponse({ error: `Invalid violationType: ${violationType}` }, 400, cors);
  }

  const callerRlPath = `rooms/${roomId}/automod/_rl_c_${callerUid}`;
  const roomRlPath   = `rooms/${roomId}/automod/_rl_room`;
  const dedupPath    = `rooms/${roomId}/automod/_lk_${violatorUid}_${action}`;
  const burstPath    = `rooms/${roomId}/automod/_lkb_${violatorUid}`;

  let blocked = false;
  let blockReason = '';
  let alreadyPosted = false;
  const now = Date.now();

  let saToken;
  try {
    saToken = await getServiceAccountToken(env);
    await fsRunTransaction(env, async (txn) => {
      const [callerRl, roomRl, dedupDoc, burstDoc] = await Promise.all([
        txn.get(callerRlPath),
        txn.get(roomRlPath),
        txn.get(dedupPath),
        txn.get(burstPath),
      ]);

      if (dedupDoc && typeof dedupDoc.expiresAt === 'number' && dedupDoc.expiresAt > now) {
        alreadyPosted = true;
        return;
      }
      if (burstDoc && typeof burstDoc.expiresAt === 'number' && burstDoc.expiresAt > now) {
        alreadyPosted = true;
        return;
      }

      const crl = callerRl ? { count: Number(callerRl.count || 0), windowStart: Number(callerRl.windowStart || now) } : { count: 0, windowStart: now };
      if (now - crl.windowStart > RL_WINDOW_MS) { crl.count = 0; crl.windowStart = now; }
      if (crl.count >= RL_CALLER_MAX) {
        blocked = true;
        blockReason = 'caller_rate_limit';
        return;
      }

      const rrl = roomRl ? { count: Number(roomRl.count || 0), windowStart: Number(roomRl.windowStart || now) } : { count: 0, windowStart: now };
      if (now - rrl.windowStart > RL_WINDOW_MS) { rrl.count = 0; rrl.windowStart = now; }
      if (rrl.count >= RL_ROOM_MAX) {
        blocked = true;
        blockReason = 'room_rate_limit';
        return;
      }

      txn.set(callerRlPath, { count: crl.count + 1, windowStart: crl.windowStart });
      txn.set(roomRlPath,   { count: rrl.count + 1, windowStart: rrl.windowStart });
      txn.set(dedupPath, {
        expiresAt: now + NOTICE_TTL_MS,
        postedAt: { __serverTimestamp: true },
        callerUid,
        violatorUid,
        action,
        violationType,
      });
      txn.set(burstPath, {
        expiresAt: now + NOTICE_BURST_MS,
        postedAt: { __serverTimestamp: true },
        callerUid,
        violatorUid,
        action,
      });
    }, saToken);
  } catch (e) {
    console.error('[post-automod-notice] Transaction error:', e.message);
    return jsonResponse({ error: 'Rate-limit/dedup transaction failed' }, 500, cors);
  }

  if (alreadyPosted) {
    return jsonResponse({ ok: true, skipped: true, reason: 'duplicate' }, 200, cors);
  }
  if (blocked) {
    return jsonResponse({ error: `Rate limit exceeded (${blockReason})` }, 429, cors);
  }

  const safeName = sanitiseName(violatorDisplayName);
  const noticeText = buildNoticeText(action, safeName, violationType);
  const tinglebotType = ACTION_TO_TYPE[action] || 'automod';

  try {
    const added = await fsAdd(`rooms/${roomId}/messages`, {
      text: noticeText,
      uid: 'tinglebot_system_official_2024',
      displayName: 'TingleBot',
      isBot: true,
      systemBot: true,
      tinglebotType,
      targetUid: violatorUid,
      createdAt: { __serverTimestamp: true },
      noReply: true,
      noReaction: true,
      noReport: true,
      noUnread: true,
    }, saToken, env);

    return jsonResponse({ ok: true, id: added.id }, 200, cors);
  } catch (e) {
    console.error('[post-automod-notice] Firestore write error:', e.message);
    return jsonResponse({ error: 'Firestore write failed' }, 500, cors);
  }
}
