// Cloudflare Pages Function: /api/getPublicRoomCount
// Public endpoint returning the total chat room count without exposing room documents.

import { buildCorsHeaders, emptyResponse, jsonResponse } from '../../cf-lib/http.js';
import {
  getProjectId,
  hasServiceAccount,
  getServiceAccountToken,
  fsCountCollection,
  fsBase,
} from '../../cf-lib/firebaseWorkers.js';

export async function onRequest(context) {
  const { request, env } = context;
  const cors = buildCorsHeaders(request, env, {
    methods: 'GET, OPTIONS',
    headers: 'Content-Type',
    allowPublicWildcard: true,
  });

  if (request.method === 'OPTIONS') return emptyResponse(204, cors);

  const projectId = getProjectId(env);
  if (!projectId) {
    return jsonResponse({ count: 0, error: 'missing_project_id' }, 200, cors);
  }

  try {
    const saToken = hasServiceAccount(env) ? await getServiceAccountToken(env) : null;
    const aggCount = await fsCountCollection('rooms', saToken, env);
    if (typeof aggCount === 'number') {
      return jsonResponse({ count: aggCount }, 200, cors, {
        'Cache-Control': 'public, max-age=300, s-maxage=300',
      });
    }

    const listRes = await fetch(`${fsBase(env)}/rooms?pageSize=200`, {
      headers: saToken ? { Authorization: `Bearer ${saToken}` } : {},
      signal: AbortSignal.timeout(6000),
    });
    if (listRes.ok) {
      const data = await listRes.json();
      const count = Array.isArray(data?.documents) ? data.documents.length : 0;
      return jsonResponse({ count, source: 'rest' }, 200, cors, {
        'Cache-Control': 'public, max-age=60',
      });
    }
  } catch (err) {
    console.error('[getPublicRoomCount] Error:', err.message);
  }

  return jsonResponse({ count: 0, error: 'fetch_failed' }, 200, cors);
}
