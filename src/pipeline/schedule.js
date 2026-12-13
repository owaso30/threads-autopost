/**
 * @fileoverview JST 時間帯に基づく投稿スロット解決および 70:30 比率・頻度ゲート制御モジュール。
 *
 * 責務:
 * - 指定スロットまたは JST 現在時刻（朝 06-10: `engagement`, 昼 11-16: `value`, 夜 17-23: `affiliate`）からのスロット解決
 * - 日次上限（3件/日）、同一スロット重複防止、最低投稿間隔（2.5時間）の強制
 * - 非イベント日における直近 7 日アフィリエイト比率（>=35%）または前日アフィリ実績に基づく `affiliate -> value` 自動切替
 *
 * 注意点:
 * - Cron 遅延が発生しても `slot=auto` によって実実行時刻の JST 時間帯へ解決され、
 *   既投稿スロットは `decidePostAction` がスキップするため二重投稿は発生しない。
 */

import {
  AFFILIATE_RATIO_CAP,
  MAX_DAILY_POSTS,
  MIN_POST_INTERVAL_HOURS,
} from "../core/config.js";
import { getJstParts, hoursBetween, jstDateKey } from "../core/time.js";

/** 有効な 3 スロット名 */
export const VALID_SLOTS = ["engagement", "value", "affiliate"];

/**
 * 明示指定または JST 現在時刻から対象投稿スロットを解決する。
 * スロット未指定かつ深夜帯（00:00〜05:59 JST）の場合は `null` を返す。
 *
 * @param {Object} [params={}] - `{ requestedSlot, now }`
 * @returns {string|null} `"engagement" | "value" | "affiliate" | null`
 */
export function resolveSlot({ requestedSlot, now = new Date() } = {}) {
  if (requestedSlot) {
    if (!VALID_SLOTS.includes(requestedSlot)) {
      throw new Error(`不正なスロット: ${requestedSlot}`);
    }
    return requestedSlot;
  }

  const { hour } = getJstParts(now);
  if (hour >= 6 && hour < 11) return "engagement";
  if (hour >= 11 && hour < 17) return "value";
  if (hour >= 17 && hour <= 23) return "affiliate";
  return null;
}

function isAffiliatePost(post) {
  return post?.slot === "affiliate" || Boolean(post?.affiliateUrl);
}

/**
 * 過去投稿実績・イベント状態・`force` フラグをもとに、今回の実行アクション（`post` / `switch` / `skip`）を決定する。
 *
 * @param {Object} [params={}] - `{ slot, ownPosts, eventInfo, now, force }`
 * @returns {{
 *   action: "post"|"switch"|"skip",
 *   targetSlot: string|null,
 *   reason: string,
 *   stats: { todayCount: number, affiliateRatio7d: number, prevDayHadAffiliate: boolean }
 * }}
 */
export function decidePostAction({
  slot,
  ownPosts = [],
  eventInfo = {},
  now = new Date(),
  force = false,
} = {}) {
  const posts = [...(ownPosts || [])]
    .filter((p) => p?.postedAt)
    .sort((a, b) => new Date(b.postedAt) - new Date(a.postedAt));

  const todayKey = jstDateKey(now);
  const yesterdayKey = jstDateKey(new Date(now.getTime() - 24 * 3600000));
  const todayPosts = posts.filter((p) => jstDateKey(p.postedAt) === todayKey);

  const sevenDaysAgoMs = now.getTime() - 7 * 24 * 3600000;
  const nowMs = now.getTime();
  const recent7d = posts.filter((p) => {
    const t = new Date(p.postedAt).getTime();
    return t >= sevenDaysAgoMs && t <= nowMs;
  });
  const aff7d = recent7d.filter(isAffiliatePost);
  const affiliateRatio7d = recent7d.length > 0 ? aff7d.length / recent7d.length : 0;
  const prevDayHadAffiliate = posts.some(
    (p) => jstDateKey(p.postedAt) === yesterdayKey && isAffiliatePost(p)
  );

  const stats = {
    todayCount: todayPosts.length,
    affiliateRatio7d,
    prevDayHadAffiliate,
  };

  if (!slot) {
    if (force) {
      return {
        action: "post",
        targetSlot: "value",
        reason: "force 指定により深夜帯から value スロットで実行",
        stats,
      };
    }
    return {
      action: "skip",
      targetSlot: null,
      reason: "深夜帯（00:00〜05:59 JST）のためスキップ",
      stats,
    };
  }

  if (force) {
    return {
      action: "post",
      targetSlot: slot,
      reason: "force 指定により投稿ゲートをバイパス",
      stats,
    };
  }

  if (todayPosts.length >= MAX_DAILY_POSTS) {
    return {
      action: "skip",
      targetSlot: null,
      reason: `1日の最大投稿数（${MAX_DAILY_POSTS}本）に到達済み`,
      stats,
    };
  }

  if (todayPosts.some((p) => p.slot === slot)) {
    return {
      action: "skip",
      targetSlot: null,
      reason: `本日すでに ${slot} スロットを投稿済み`,
      stats,
    };
  }

  const lastPost = posts[0];
  if (lastPost) {
    const elapsed = hoursBetween(lastPost.postedAt, now);
    if (elapsed < MIN_POST_INTERVAL_HOURS) {
      return {
        action: "skip",
        targetSlot: null,
        reason: `直近投稿から ${elapsed.toFixed(1)}時間（最低 ${MIN_POST_INTERVAL_HOURS}時間間隔）`,
        stats,
      };
    }
  }

  // 非アフィリ70:アフィリ30 の健全性を維持するため、セール/イベント日以外は連続アフィリと35%超を自動抑制する
  if (slot === "affiliate" && !eventInfo?.isEventDay) {
    if (affiliateRatio7d >= AFFILIATE_RATIO_CAP || prevDayHadAffiliate) {
      if (todayPosts.some((p) => p.slot === "value")) {
        return {
          action: "skip",
          targetSlot: null,
          reason: "非イベント日の7:3比率制御により value へ切替対象だが、本日 value 投稿済みのためスキップ",
          stats,
        };
      }
      return {
        action: "switch",
        targetSlot: "value",
        reason: "非イベント日のため7:3比率制御（直近7日アフィリ比率または前日アフィリ実績）により value へ自動切替",
        stats,
      };
    }
  }

  return {
    action: "post",
    targetSlot: slot,
    reason: "投稿条件を満たしています",
    stats,
  };
}
