// Cloudflare Pages Function: /api/moderationAction
// Owner/Admin/Moderator only: ban, unban, mute, unmute, kick, unkick a user.

import { buildCorsHeaders, emptyResponse, extractBearerToken, jsonResponse, parseJsonBody } from '../../cf-lib/http.js';
import { verifyToken, resolveUserRole, fsGet, fsSet, fsPatch, fsDelete } from '../../cf-lib/firebaseWorkers.js';

const STAFF_ROLES = ['owner', 'admin', 'moderator'];
const ALLOWED_ACTIONS = ['ban', 'unban', 'mute', 'unmute', 'kick', 'unkick'];

const sanitizeText = (s, max = 500) => String(s || '').replace(/<[^>]*>/g, '').trim().slice(0, max);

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

  const { targetUid, action } = body;
  if (!targetUid || typeof targetUid !== 'string' || targetUid.includes('/') || targetUid.includes('..')) {
    return jsonResponse({ error: 'targetUid required' }, 400, cors);
  }
  if (!ALLOWED_ACTIONS.includes(action)) {
    return jsonResponse({ error: `action must be one of ${ALLOWED_ACTIONS.join(', ')}` }, 400, cors);
  }

  const staff = await verifyToken(token, STAFF_ROLES, env);
  if (!staff.ok) return jsonResponse({ error: staff.err || 'Access denied' }, 403, cors);

  const target = await fsGet(`users/${targetUid}`, token, env).catch(() => null);
  if (!target) return jsonResponse({ error: 'Target user not found' }, 404, cors);

  const targetRole = resolveUserRole(target.role, target.badge);
  if (STAFF_ROLES.includes(targetRole) && staff.role !== 'owner') {
    return jsonResponse({ error: 'Only the owner can moderate a staff account' }, 403, cors);
  }

  const now = new Date().toISOString();
  const staffName = staff.displayName || staff.uid;

  try {
    switch (action) {
      case 'ban': {
        const { reason: _reason = '', duration = null, expiresAt = null, adminNotes: _adminNotes = '', appealAllowed = false } = body;
        const banInfo = {
          reason: sanitizeText(_reason),
          bannedBy: staffName,
          bannedAt: now,
          banUntil: expiresAt || null,
          duration,
          adminNotes: sanitizeText(_adminNotes),
          appealAllowed: !!appealAllowed,
        };
        await fsPatch(`users/${targetUid}`, { isBanned: true, banInfo }, token, env);
        return jsonResponse({ ok: true, banInfo }, 200, cors);
      }

      case 'unban': {
        await fsPatch(`users/${targetUid}`, { isBanned: false, banInfo: null }, token, env);
        return jsonResponse({ ok: true }, 200, cors);
      }

      case 'mute': {
        const { reason: _muteReason = '', duration = null, expiresAt = null } = body;
        const mutedInfo = {
          isMuted: true,
          mutedAt: now,
          mutedBy: staffName,
          reason: sanitizeText(_muteReason),
          duration,
          muteUntil: expiresAt || null,
        };
        await fsPatch(`users/${targetUid}`, { mutedInfo }, token, env);
        return jsonResponse({ ok: true, mutedInfo }, 200, cors);
      }

      case 'unmute': {
        const mutedInfo = { isMuted: false, mutedAt: null, mutedBy: null, reason: null, muteUntil: null };
        await fsPatch(`users/${targetUid}`, { mutedInfo }, token, env);
        return jsonResponse({ ok: true, mutedInfo }, 200, cors);
      }

      case 'kick': {
        const { reason: _kickReason = 'Kicked by admin', duration = null, expiresAt = null, roomId = null, roomName = null } = body;
        const reason = sanitizeText(_kickReason);
        if (roomId) {
          await fsSet(`rooms/${roomId}/kickedUsers/${targetUid}`, {
            uid: targetUid,
            displayName: target.displayName || '',
            reason,
            kickedBy: staffName,
            kickedAt: now,
            duration,
            kickDuration: duration,
            kickUntil: expiresAt || null,
            roomId,
            roomName: roomName || roomId,
          }, token, env);
        }
        const kickedFrom = roomId ? { roomId, kickedAt: now, kickedBy: staffName, reason } : null;
        await fsPatch(`users/${targetUid}`, { kickedFrom }, token, env);
        return jsonResponse({ ok: true, kickedFrom }, 200, cors);
      }

      case 'unkick': {
        const { roomId = null } = body;
        if (roomId) {
          await fsDelete(`rooms/${roomId}/kickedUsers/${targetUid}`, token, env);
        }
        await fsPatch(`users/${targetUid}`, { kickedFrom: null }, token, env);
        return jsonResponse({ ok: true }, 200, cors);
      }

      default:
        return jsonResponse({ error: 'Unhandled action' }, 400, cors);
    }
  } catch (e) {
    console.error('[moderationAction] error:', e.message);
    return jsonResponse({ error: 'Action failed' }, 500, cors);
  }
}
