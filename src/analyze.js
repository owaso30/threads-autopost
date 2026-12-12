import { VALID_SLOTS } from "./schedule.js";
import { hoursBetween, toJstHour } from "./time.js";

function median(numbers = []) {
  const sorted = numbers.filter((n) => Number.isFinite(n)).sort((a, b) => a - b);
  if (sorted.length === 0) return 0;
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 1
    ? sorted[mid]
    : (sorted[mid - 1] + sorted[mid]) / 2;
}

function summarizeSlot(posts, minSampleGate, now) {
  const mature = posts.filter(
    (p) => (p.verdict && p.verdict !== "pending") || (p.postedAt && hoursBetween(p.postedAt, now) >= 12)
  );
  const views = mature.map((p) => Number(p.metrics?.views || 0));
  const rates = mature.map((p) => Number(p.metrics?.engagementRate || 0));

  const winCount = mature.filter((p) => p.verdict === "win").length;
  const neutralCount = mature.filter((p) => p.verdict === "neutral").length;
  const loseCount = mature.filter((p) => p.verdict === "lose").length;

  const avgViews = views.length
    ? Number((views.reduce((a, b) => a + b, 0) / views.length).toFixed(1))
    : 0;
  const avgEngagementRate = rates.length
    ? Number((rates.reduce((a, b) => a + b, 0) / rates.length).toFixed(4))
    : 0;

  return {
    count: posts.length,
    matureCount: mature.length,
    gatePassed: mature.length >= minSampleGate,
    medianViews: Number(median(views).toFixed(1)),
    avgViews,
    avgEngagementRate,
    winCount,
    neutralCount,
    loseCount,
    winRate: mature.length > 0 ? Number((winCount / mature.length).toFixed(4)) : 0,
  };
}

function topKeys(items, keyFn, limit = 5) {
  const counts = new Map();
  for (const item of items) {
    const k = keyFn(item);
    if (k === null || k === undefined || k === "") continue;
    counts.set(k, (counts.get(k) || 0) + 1);
  }
  return [...counts.entries()]
    .sort((a, b) => b[1] - a[1])
    .slice(0, limit)
    .map(([key, count]) => ({ key, count }));
}

/**
 * Analyze own posts & account insights with noise-prevention sample gates.
 */
export function analyzePlaybook({
  ownPosts = [],
  accountInsights = [],
  nicheConfig = {},
  existingPlaybook = {},
  now = new Date(),
} = {}) {
  const minSampleGate = existingPlaybook?.learned?.minSampleGate ?? 10;
  const minWinViews = existingPlaybook?.learned?.minWinViews ?? 200;

  const bySlot = {};
  const gatedWinners = [];

  for (const slot of VALID_SLOTS) {
    const slotPosts = (ownPosts || []).filter((p) => p?.slot === slot);
    const summary = summarizeSlot(slotPosts, minSampleGate, now);
    bySlot[slot] = summary;

    if (summary.gatePassed) {
      const slotWins = slotPosts.filter(
        (p) => p.verdict === "win" && Number(p.metrics?.views || 0) >= minWinViews
      );
      gatedWinners.push(...slotWins);
    }
  }

  const winningAngles = gatedWinners.length
    ? topKeys(gatedWinners.filter((p) => p.slot === "affiliate"), (p) => p.angle)
    : [];

  const winningPatterns = gatedWinners.length
    ? {
        categories: topKeys(gatedWinners, (p) => p.categoryId),
        topicTags: topKeys(gatedWinners, (p) => p.topicTag),
        hoursJst: topKeys(gatedWinners, (p) => toJstHour(p.postedAt)),
      }
    : [];

  const winners = gatedWinners
    .sort((a, b) => Number(b.metrics?.views || 0) - Number(a.metrics?.views || 0))
    .slice(0, 30)
    .map((p) => ({
      id: p.id,
      slot: p.slot,
      angle: p.angle || null,
      categoryId: p.categoryId || null,
      topicTag: p.topicTag || "",
      itemCode: p.itemCode || null,
      itemName: p.itemName || null,
      views: Number(p.metrics?.views || 0),
      engagementRate: Number(p.metrics?.engagementRate || 0),
      postedAt: p.postedAt,
    }));

  const latestAccount = (accountInsights || [])[0] || null;

  const playbook = {
    version: 2,
    updatedAt: now.toISOString(),
    nicheId: nicheConfig?.nicheId || existingPlaybook?.nicheId || "rakuten-deals-daily",
    stats: {
      bySlot,
      accountLatest: latestAccount,
    },
    learned: {
      winningAngles,
      winningPatterns,
      minSampleGate,
      minWinViews,
    },
  };

  return { playbook, winners };
}
