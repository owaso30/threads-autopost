import { fetchAccountInsights, fetchMediaInsights } from "./threads.js";
import { hoursBetween, jstDateKey } from "./time.js";

function median(numbers = []) {
  const sorted = numbers.filter((n) => Number.isFinite(n)).sort((a, b) => a - b);
  if (sorted.length === 0) return 0;
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 1
    ? sorted[mid]
    : (sorted[mid - 1] + sorted[mid]) / 2;
}

/**
 * Evaluate win/neutral/lose/pending verdicts per slot based on mature post medians.
 */
export function evaluateVerdicts(posts = [], now = new Date()) {
  const matureViewsBySlot = new Map();

  for (const post of posts) {
    if (!post?.postedAt) continue;
    const ageHours = hoursBetween(post.postedAt, now);
    if (ageHours < 12) continue;

    const slot = post.slot || "affiliate";
    if (!matureViewsBySlot.has(slot)) matureViewsBySlot.set(slot, []);
    matureViewsBySlot.get(slot).push(Number(post.metrics?.views || 0));
  }

  const medianBySlot = new Map();
  for (const [slot, viewsList] of matureViewsBySlot.entries()) {
    medianBySlot.set(slot, viewsList.length >= 5 ? median(viewsList) : 200);
  }

  for (const post of posts) {
    if (!post?.postedAt) {
      post.verdict = "pending";
      continue;
    }

    const ageHours = hoursBetween(post.postedAt, now);
    if (ageHours < 12) {
      post.verdict = "pending";
      continue;
    }

    const slot = post.slot || "affiliate";
    const medianViews = medianBySlot.get(slot) ?? 200;
    const views = Number(post.metrics?.views || 0);
    const engagementRate = Number(post.metrics?.engagementRate || 0);

    if (
      (views >= 200 && views >= medianViews * 1.8) ||
      (views >= 100 && engagementRate >= 0.03)
    ) {
      post.verdict = "win";
    } else if (ageHours >= 24 && views < Math.max(50, medianViews * 0.6)) {
      post.verdict = "lose";
    } else {
      post.verdict = "neutral";
    }
  }

  return posts;
}

/**
 * Refresh media insights for posts aged 30m..14d, excluding self-replies.
 */
export async function refreshPostInsights({
  ownPosts = [],
  now = new Date(),
  fetchMediaInsightsFn = fetchMediaInsights,
} = {}) {
  const posts = (ownPosts || []).map((p) => ({ ...p }));
  let updatedCount = 0;

  for (const post of posts) {
    if (!post?.id || !post?.postedAt) continue;
    const ageHours = hoursBetween(post.postedAt, now);
    if (ageHours < 0.5 || ageHours > 14 * 24) continue;

    try {
      const metrics = await fetchMediaInsightsFn(post.id);
      const ownReplyCount = Array.isArray(post.replyIds) ? post.replyIds.length : 0;
      const organicReplies = Math.max(0, Number(metrics.replies || 0) - ownReplyCount);
      const views = Number(metrics.views || 0);
      const quotes = Number(metrics.quotes || 0);
      const reposts = Number(metrics.reposts || 0);
      const shares = Number(metrics.shares || 0);
      const likes = Number(metrics.likes || 0);

      const engagementScore =
        organicReplies * 5 + quotes * 4 + reposts * 3 + shares * 3 + likes * 1;
      const engagementRate =
        views > 0 ? Number((engagementScore / views).toFixed(4)) : 0;

      post.metrics = {
        views,
        likes,
        replies: Number(metrics.replies || 0),
        reposts,
        quotes,
        shares,
        organicReplies,
        engagementScore,
        engagementRate,
      };
      post.metricsAt = now.toISOString();
      updatedCount += 1;
    } catch (err) {
      console.warn(`Insights取得スキップ (${post.id}):`, err?.message || err);
    }
  }

  evaluateVerdicts(posts, now);
  return { posts, updatedCount };
}

/**
 * Fetch and upsert daily account-level insights (retained up to 365 days).
 */
export async function refreshAccountInsights({
  accountInsights = [],
  now = new Date(),
  fetchAccountInsightsFn = fetchAccountInsights,
} = {}) {
  const metrics = await fetchAccountInsightsFn();
  const date = jstDateKey(now);
  const todayEntry = {
    date,
    updatedAt: now.toISOString(),
    ...metrics,
  };

  const filtered = (accountInsights || []).filter((row) => row?.date !== date);
  const daily = [todayEntry, ...filtered]
    .sort((a, b) => String(b.date).localeCompare(String(a.date)))
    .slice(0, 365);

  return { daily, todayEntry };
}
