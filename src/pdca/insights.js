/**
 * @fileoverview Threads メディア／アカウントインサイト収集およびスロット別勝敗判定（PDCA フェーズ1）モジュール。
 *
 * 責務:
 * - 投稿後 30 分〜14 日の投稿を対象に Threads Insights API から反応指標を取得
 * - 自己リプライ（アフィリエイト URL 等）を除外した純反応数 `organicReplies` と重み付き `engagementScore` の算出
 * - 投稿後 12 時間以上の成熟投稿を用いたスロット別中央値（5件未満時は 200 views）に基づく `win` / `neutral` / `lose` / `pending` 判定
 * - アカウント日次インサイトの JST 日付別 upsert（最大 365 日保持）
 *
 * 注意点:
 * - `median` は `analyze.js` からも共有利用される。
 */

import { fetchAccountInsights, fetchMediaInsights } from "../clients/threads.js";
import { hoursBetween, jstDateKey } from "../core/time.js";

/**
 * 数値配列の中央値を返す（空配列時は `0`）。
 *
 * @param {Array<number>} [numbers=[]] - 対象数値配列
 * @returns {number} 中央値
 */
export function median(numbers = []) {
  const sorted = numbers.filter((n) => Number.isFinite(n)).sort((a, b) => a - b);
  if (sorted.length === 0) return 0;
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 1
    ? sorted[mid]
    : (sorted[mid - 1] + sorted[mid]) / 2;
}

/**
 * 各投稿の経過時間とスロット別中央値を基に、勝敗ステータス（`win` / `neutral` / `lose` / `pending`）を判定・更新する。
 *
 * @param {Array<Object>} [posts=[]] - 投稿レコード配列（各要素の `verdict` を更新して返す）
 * @param {Date|string|number} [now=new Date()] - 判定基準日時
 * @returns {Array<Object>} 更新後の投稿配列
 */
export function evaluateVerdicts(posts = [], now = new Date()) {
  const matureViewsBySlot = new Map();

  for (const post of posts) {
    if (!post?.postedAt) continue;
    const ageHours = hoursBetween(post.postedAt, now);
    // 投稿直後 12 時間未満はまだ初速が安定しないため母集団から外す
    if (ageHours < 12) continue;

    const slot = post.slot || "affiliate";
    if (!matureViewsBySlot.has(slot)) matureViewsBySlot.set(slot, []);
    matureViewsBySlot.get(slot).push(Number(post.metrics?.views || 0));
  }

  const medianBySlot = new Map();
  for (const [slot, viewsList] of matureViewsBySlot.entries()) {
    // サンプルが 5 件未満の初期運用時は基準値が暴れないよう 200 views を既定基準とする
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
 * 投稿後 30 分〜14 日以内の投稿について最新のメディアインサイトを取得し、
 * 自己リプライ数を差し引いた `organicReplies`・`engagementScore`・勝敗判定を更新する。
 *
 * @param {Object} [params={}] - `{ ownPosts, now, fetchMediaInsightsFn }`
 * @returns {Promise<{ posts: Array<Object>, updatedCount: number }>}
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
      // 自身の商品リンク付きリプライが反応数に混ざるノイズを防ぐ
      const ownReplyCount = Array.isArray(post.replyIds) ? post.replyIds.length : 0;
      const organicReplies = Math.max(0, Number(metrics.replies || 0) - ownReplyCount);
      const views = Number(metrics.views || 0);
      const quotes = Number(metrics.quotes || 0);
      const reposts = Number(metrics.reposts || 0);
      const shares = Number(metrics.shares || 0);
      const likes = Number(metrics.likes || 0);

      // 会話誘発（organicReplies=5）と拡散（quotes=4, reposts/shares=3）をいいね（1）より高く重み付けする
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
 * アカウント全体のインサイトを取得し、JST 日付キーで日次配列を upsert（最大 365 日分保持）する。
 *
 * @param {Object} [params={}] - `{ accountInsights, now, fetchAccountInsightsFn }`
 * @returns {Promise<{ daily: Array<Object>, todayEntry: Object }>}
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
