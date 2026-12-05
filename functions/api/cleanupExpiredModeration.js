// Cloudflare Pages Function: /api/cleanupExpiredModeration
// Authenticated HTTP trigger (CRON_SECRET or Owner ID token) for expired bans, mutes, kicks & rate limits.
// Automated 15-minute execution runs in /workers/cron-worker.js.

import {
  buildCorsHeaders,
  emptyResponse,
  extractBearerToken,
  jsonResponse,
  timingSafeEqualStr,
} from '../../cf-lib/http.js';
import { verifyToken } from '../../cf-lib/firebaseWorkers.js';
import { runModerationCleanup } from '../../cf-lib/scheduledTasks.js';

export async function onRequest(context) {
  const { request, env } = context;
  const cors = buildCorsHeaders(request, env, { methods: 'GET, POST, OPTIONS' });

  if (request.method === 'OPTIONS') return emptyResponse(204, cors);
  if (request.method !== 'GET' && request.method !== 'POST') {
    return jsonResponse({ error: 'Method not allowed' }, 405, cors);
  }

  const token = extractBearerToken(request);
  if (!token) return jsonResponse({ error: 'Authorization required' }, 401, cors);

  const cronAuthorized = env.CRON_SECRET && timingSafeEqualStr(token, env.CRON_SECRET);
  if (!cronAuthorized) {
    const auth = await verifyToken(token, ['owner'], env);
    if (!auth.ok) return jsonResponse({ error: 'Forbidden — owner or CRON_SECRET required' }, 403, cors);
  }

  const start = Date.now();
  try {
    const result = await runModerationCleanup(env);
    return jsonResponse({ success: true, durationMs: Date.now() - start, ...result }, 200, cors);
  } catch (e) {
    console.error('[cleanupExpiredModeration] Fatal error:', e.message);
    return jsonResponse({ error: e.message }, 500, cors);
  }
}
