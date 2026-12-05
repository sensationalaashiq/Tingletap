// Companion Cloudflare Worker for TingleTap Scheduled Cron Triggers
// Deploy alongside Cloudflare Pages via: wrangler deploy --config workers/wrangler.toml
//
// Cron schedules:
//   "*/15 * * * *" -> cleanupExpiredModeration
//   "0 * * * *"    -> cleanupExpiredVerifications + computeLeaderboard

import {
  runModerationCleanup,
  runVerificationsCleanup,
  runComputeLeaderboard,
} from '../cf-lib/scheduledTasks.js';

export default {
  async scheduled(event, env, ctx) {
    const cron = event.cron;
    const tasks = [];

    if (cron === '*/15 * * * *') {
      tasks.push(
        runModerationCleanup(env).then(res => {
          console.log('[cron-worker] moderation cleanup:', res);
        })
      );
    }

    if (cron === '0 * * * *') {
      tasks.push(
        runVerificationsCleanup(env).then(res => {
          console.log('[cron-worker] verifications cleanup:', res);
        }),
        runComputeLeaderboard(env).then(res => {
          console.log('[cron-worker] leaderboard compute:', res);
        })
      );
    }

    // Fallback if triggered manually via Wrangler test cron
    if (tasks.length === 0) {
      tasks.push(
        runModerationCleanup(env),
        runVerificationsCleanup(env),
        runComputeLeaderboard(env)
      );
    }

    ctx.waitUntil(Promise.allSettled(tasks));
  },

  async fetch() {
    return new Response('TingleTap Cron Worker active.', { status: 200 });
  },
};
