// Cloudflare Pages Function: /api/reviewRJApplication
// Owner/Admin only: approve, reject, or request resubmission of an RJ application.

import { buildCorsHeaders, emptyResponse, extractBearerToken, jsonResponse, parseJsonBody } from '../../cf-lib/http.js';
import { verifyToken, fsGet, fsPatch } from '../../cf-lib/firebaseWorkers.js';
import { deleteObjects } from '../../cf-lib/r2Workers.js';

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

  const { applicantUid, action, reviewNotes } = body;
  if (!applicantUid || typeof applicantUid !== 'string' || applicantUid.includes('/') || applicantUid.includes('..')) {
    return jsonResponse({ error: 'applicantUid required' }, 400, cors);
  }
  if (!['approve', 'reject', 'request_resubmit'].includes(action)) {
    return jsonResponse({ error: 'action must be approve, reject, or request_resubmit' }, 400, cors);
  }

  const reviewer = await verifyToken(token, ['owner', 'admin'], env);
  if (!reviewer.ok) return jsonResponse({ error: reviewer.err }, 403, cors);

  let app;
  try {
    app = await fsGet(`rjApplications/${applicantUid}`, token, env);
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
    const keysToDelete = [app.introKey, app.songKey, app.welcomeKey].filter(Boolean);
    if (keysToDelete.length > 0) {
      await deleteObjects(keysToDelete, env).catch(e => {
        console.error('[reviewRJApplication] R2 delete error:', e.message);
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
    appUpdate.introKey = null;
    appUpdate.songKey = null;
    appUpdate.welcomeKey = null;
  }
  if (action === 'reject') {
    appUpdate.reapplyEligibleAt = now;
  }

  try {
    await fsPatch(`rjApplications/${applicantUid}`, appUpdate, token, env);
  } catch (e) {
    console.error('[reviewRJApplication] Firestore app update error:', e.message);
    return jsonResponse({ error: 'Failed to update application' }, 500, cors);
  }

  if (action === 'approve') {
    await fsPatch(`users/${applicantUid}`, {
      badge: 'rj',
      rjVerifiedAt: now,
      rjVerifiedBy: reviewerName,
    }, token, env).catch(e => console.error('[reviewRJApplication] users update error:', e.message));
  }

  return jsonResponse({
    success: true,
    action,
    applicantUid,
    reviewedBy: reviewerName,
    reviewedAt: now,
  }, 200, cors);
}
