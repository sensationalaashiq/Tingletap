// Shared scheduled task runners executed by both:
//   - /workers/cron-worker.js (Cloudflare Worker Cron Triggers: every 15m & hourly)
//   - /functions/api/cleanupExpiredModeration.js, cleanupExpiredVerifications.js, computeLeaderboard.js (authenticated HTTP endpoints)

import {
  hasServiceAccount,
  getServiceAccountToken,
  fsRunQuery,
  fsCommitWrites,
  fsSet,
  buildFirestoreUpdateWrite,
  getProjectId,
} from './firebaseWorkers.js';
import { deleteObjects } from './r2Workers.js';

function parseDurationString(value) {
  if (!value || value === 'permanent') return Infinity;
  const s = String(value).toLowerCase().trim();
  if (s === 'permanent' || s === 'never') return Infinity;
  const n = parseFloat(s);
  if (!n || Number.isNaN(n)) return Infinity;
  if (s.includes('d'))  return n * 86_400_000;
  if (s.includes('h'))  return n * 3_600_000;
  if (s.includes('mo')) return n * 30 * 86_400_000;
  if (s.includes('m'))  return n * 60_000;
  if (s.includes('w'))  return n * 7 * 86_400_000;
  if (s.includes('y'))  return n * 365 * 86_400_000;
  return n * 60_000;
}

async function flushCommitWrites(writes, token, env) {
  for (let i = 0; i < writes.length; i += 480) {
    await fsCommitWrites(writes.slice(i, i + 480), token, env);
  }
}

export async function runModerationCleanup(env = {}) {
  if (!hasServiceAccount(env)) {
    return { mutesCleared: 0, bansCleared: 0, kicksCleared: 0, error: 'admin_not_configured' };
  }

  const saToken = await getServiceAccountToken(env);
  const projectId = getProjectId(env);
  const now = new Date().toISOString();
  const stats = { mutesCleared: 0, bansCleared: 0, kicksCleared: 0, rateLimitsCleared: 0 };

  // 1. Expired mutes
  const mutedUsers = await fsRunQuery({
    from: [{ collectionId: 'users' }],
    where: {
      fieldFilter: {
        field: { fieldPath: 'mutedInfo.isMuted' },
        op: 'EQUAL',
        value: { booleanValue: true },
      },
    },
    limit: 200,
  }, saToken, env);

  const muteWrites = [];
  for (const userDoc of mutedUsers) {
    const muteUntil = userDoc.mutedInfo?.muteUntil;
    if (!muteUntil || muteUntil >= now) continue;
    muteWrites.push(buildFirestoreUpdateWrite(userDoc._name, {
      'mutedInfo.isMuted': false,
      'mutedInfo.muteUntil': null,
      'mutedInfo.mutedAt': null,
      'mutedInfo.duration': null,
      'mutedInfo.reason': null,
      'mutedInfo.mutedBy': null,
      'mutedInfo.unmutedAt': now,
      'mutedInfo.unmutedBy': 'System (scheduled expiry)',
    }));
    stats.mutesCleared++;
  }
  await flushCommitWrites(muteWrites, saToken, env);

  // 2. Expired bans
  const bannedUsers = await fsRunQuery({
    from: [{ collectionId: 'users' }],
    where: {
      fieldFilter: {
        field: { fieldPath: 'isBanned' },
        op: 'EQUAL',
        value: { booleanValue: true },
      },
    },
    limit: 200,
  }, saToken, env);

  const banWrites = [];
  for (const data of bannedUsers) {
    const banUntil = data.banInfo?.banUntil;
    let expired = false;
    if (banUntil) {
      expired = banUntil < now;
    } else if (data.bannedAt && data.banDuration && data.banDuration !== 'permanent') {
      const bannedAtMs = typeof data.bannedAt === 'string' ? new Date(data.bannedAt).getTime() : null;
      if (bannedAtMs) {
        const durMs = parseDurationString(data.banDuration);
        if (durMs !== Infinity) expired = Date.now() > bannedAtMs + durMs;
      }
    }
    if (!expired) continue;
    banWrites.push(buildFirestoreUpdateWrite(data._name, {
      isBanned: false,
      banInfo: null,
      banReason: null,
      bannedAt: null,
      banDuration: null,
      unbannedAt: now,
      unbannedBy: 'System (scheduled expiry)',
    }));
    stats.bansCleared++;
  }
  await flushCommitWrites(banWrites, saToken, env);

  // 3. Expired kicks (collectionGroup query across rooms/*/kickedUsers)
  const expiredKicks = await fsRunQuery({
    from: [{ collectionId: 'kickedUsers', allDescendants: true }],
    where: {
      fieldFilter: {
        field: { fieldPath: 'kickUntil' },
        op: 'LESS_THAN',
        value: { stringValue: now },
      },
    },
    limit: 200,
  }, saToken, env);

  const kickWrites = [];
  for (const kickDoc of expiredKicks) {
    kickWrites.push({ delete: kickDoc._name });
    if (kickDoc.uid) {
      kickWrites.push(buildFirestoreUpdateWrite(
        `projects/${projectId}/databases/(default)/documents/users/${kickDoc.uid}`,
        { kickedFrom: null, lastAutoUnkick: now }
      ));
    }
    stats.kicksCleared++;
  }
  await flushCommitWrites(kickWrites, saToken, env);

  // 4. Expired _rateLimits counters
  const nowMs = Date.now();
  const expiredRl = await fsRunQuery({
    from: [{ collectionId: '_rateLimits' }],
    where: {
      fieldFilter: {
        field: { fieldPath: 'resetAt' },
        op: 'LESS_THAN',
        value: { integerValue: String(nowMs) },
      },
    },
    limit: 200,
  }, saToken, env);

  const rlWrites = expiredRl.map(doc => ({ delete: doc._name }));
  await flushCommitWrites(rlWrites, saToken, env);
  stats.rateLimitsCleared = expiredRl.length;

  return stats;
}

export async function runVerificationsCleanup(env = {}) {
  if (!hasServiceAccount(env)) {
    return { cleaned: 0, error: 'admin_not_configured' };
  }

  const saToken = await getServiceAccountToken(env);
  const cutoffIso = new Date(Date.now() - 48 * 60 * 60 * 1000).toISOString();

  const expiredApps = await fsRunQuery({
    from: [{ collectionId: 'badgeApplications' }],
    where: {
      compositeFilter: {
        op: 'AND',
        filters: [
          {
            fieldFilter: {
              field: { fieldPath: 'status' },
              op: 'EQUAL',
              value: { stringValue: 'pending' },
            },
          },
          {
            fieldFilter: {
              field: { fieldPath: 'submittedAt' },
              op: 'LESS_THAN',
              value: { timestampValue: cutoffIso },
            },
          },
        ],
      },
    },
    limit: 50,
  }, saToken, env);

  if (!expiredApps.length) {
    return { cleaned: 0 };
  }

  let cleaned = 0;
  const writes = [];
  const expiredAt = new Date().toISOString();

  for (const appDoc of expiredApps) {
    const keysToDelete = [appDoc.videoKey, appDoc.audioKey].filter(Boolean);
    if (keysToDelete.length > 0) {
      await deleteObjects(keysToDelete, env).catch(e => {
        console.error(`[cleanupExpiredVerifications] R2 delete failed for ${appDoc._id}:`, e.message);
      });
    }
    writes.push(buildFirestoreUpdateWrite(appDoc._name, {
      status: 'expired',
      expiredAt,
      videoKey: null,
      audioKey: null,
    }));
    cleaned++;
  }

  await flushCommitWrites(writes, saToken, env);
  return { cleaned };
}

export async function runComputeLeaderboard(env = {}) {
  if (!hasServiceAccount(env)) {
    return { skipped: true, reason: 'admin_not_configured' };
  }

  const saToken = await getServiceAccountToken(env);
  const TYPES = ['senders', 'receivers'];
  const PERIODS = ['today', 'week', 'month', 'all'];
  const TOP_N = 20;

  const now = new Date();
  const todayKey = now.toISOString().slice(0, 10);
  const weekStart = new Date(now);
  weekStart.setDate(now.getDate() - 7);
  const monthStart = new Date(now.getFullYear(), now.getMonth(), 1);

  const stats = { computed: 0, errors: 0 };

  for (const type of TYPES) {
    const txType = type === 'senders' ? 'gift_sent' : 'gift_received';
    const allTxs = await fsRunQuery({
      from: [{ collectionId: 'coinTransactions' }],
      where: {
        fieldFilter: {
          field: { fieldPath: 'type' },
          op: 'EQUAL',
          value: { stringValue: txType },
        },
      },
      orderBy: [{ field: { fieldPath: 'timestamp' }, direction: 'DESCENDING' }],
    }, saToken, env);

    for (const period of PERIODS) {
      try {
        const filtered = allTxs.filter(tx => {
          if (!tx.timestamp) return false;
          const ts = new Date(tx.timestamp);
          if (Number.isNaN(ts.getTime())) return false;
          if (period === 'today') return ts.toISOString().slice(0, 10) === todayKey;
          if (period === 'week')  return ts >= weekStart;
          if (period === 'month') return ts >= monthStart;
          return true;
        });

        const map = {};
        for (const tx of filtered) {
          const uid = tx.uid;
          if (!uid) continue;
          if (!map[uid]) map[uid] = { uid, coins: 0, gifts: 0 };
          map[uid].coins += Math.abs(Number(tx.coins || 0));
          map[uid].gifts += 1;
        }

        const top = Object.values(map)
          .sort((a, b) => b.coins - a.coins)
          .slice(0, TOP_N);

        await fsSet(`leaderboard/${type}_${period}`, {
          type,
          period,
          top,
          computedAt: now.toISOString(),
          totalTransactions: allTxs.length,
        }, saToken, env);

        stats.computed++;
      } catch (e) {
        console.error(`[computeLeaderboard] Error for ${type}/${period}:`, e.message);
        stats.errors++;
      }
    }
  }

  return stats;
}
