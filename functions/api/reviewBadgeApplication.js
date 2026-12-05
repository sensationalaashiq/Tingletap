// Cloudflare Pages Function: /api/reviewBadgeApplication
// Owner/Admin only: approve, reject, or request resubmission of a badge application.

import { buildCorsHeaders, emptyResponse, extractBearerToken, jsonResponse, parseJsonBody } from '../../cf-lib/http.js';
import { verifyToken, fsGet, fsPatch } from '../../cf-lib/firebaseWorkers.js';
import { deleteObjects } from '../../cf-lib/r2Workers.js';

const VALID_BADGES = ['gold_knight', 'platinum_lord', 'diamond_king', 'ruby_queen', 'emerald_empress', 'sapphire_goddess', 'rj'];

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

  const { applicantUid, action, reviewNotes, badgeKey } = body;
  if (!applicantUid || typeof applicantUid !== 'string' || applicantUid.includes('/') || applicantUid.includes('..')) {
    return jsonResponse({ error: 'applicantUid required' }, 400, cors);
  }
  if (!['approve', 'reject', 'request_resubmit'].includes(action)) {
    return jsonResponse({ error: 'action must be approve, reject, or request_resubmit' }, 400, cors);
  }

  const finalBadgeKey = VALID_BADGES.includes(badgeKey) ? badgeKey : 'gold_knight';

  const reviewer = await verifyToken(token, ['owner', 'admin'], env);
  if (!reviewer.ok) return jsonResponse({ error: reviewer.err }, 403, cors);

  let app;
  try {
    app = await fsGet(`badgeApplications/${applicantUid}`, token, env);
  } catch {
    return jsonResponse({ error: 'Failed to fetch application' }, 500, cors);
  }

  if (!app) return jsonResponse({ error: 'Application not found' }, 404, cors);
  if (app.status === 'approved' && action === 'approve') {
    return jsonResponse({ error: 'Already approved' }, 409, cors);
  }

  const now = new Date().toISOString();
  const reviewerName = reviewer.displayName || reviewer.uid;

  if (action === 'approve' || action === 'reject') {
    const keysToDelete = [app.videoKey, app.audioKey].filter(Boolean);
    if (keysToDelete.length > 0) {
      await deleteObjects(keysToDelete, env).catch(e => {
        console.error('[reviewBadgeApplication] R2 delete error:', e.message);
      });
    }
  }

  const appUpdate = {
    status: action === 'approve' ? 'approved' : action === 'reject' ? 'rejected' : 'resubmit_requested',
    reviewNotes: reviewNotes || '',
    reviewedBy: reviewerName,
    reviewedAt: now,
  };

  if (action === 'approve' || action === 'reject') {
    appUpdate.videoKey = null;
    appUpdate.audioKey = null;
  }
  if (action === 'reject') {
    appUpdate.reapplyEligibleAt = now;
  }

  try {
    await fsPatch(`badgeApplications/${applicantUid}`, appUpdate, token, env);
  } catch (e) {
    console.error('[reviewBadgeApplication] Firestore app update error:', e.message);
    return jsonResponse({ error: 'Failed to update application' }, 500, cors);
  }

  if (action === 'approve') {
    await fsPatch(`users/${applicantUid}`, {
      badge: finalBadgeKey,
      verifiedAt: now,
      badgeVerifiedBy: reviewerName,
    }, token, env).catch(e => console.error('[reviewBadgeApplication] users update error:', e.message));

    await fsPatch(`publicProfiles/${applicantUid}`, {
      badge: finalBadgeKey,
      verifiedAt: now,
    }, token, env).catch(e => console.error('[reviewBadgeApplication] publicProfiles update error:', e.message));
  }

  return jsonResponse({
    success: true,
    action,
    applicantUid,
    reviewedBy: reviewerName,
    reviewedAt: now,
  }, 200, cors);
}
