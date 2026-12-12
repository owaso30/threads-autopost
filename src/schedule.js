import {
  AFFILIATE_RATIO_CAP,
  MAX_DAILY_POSTS,
  MIN_POST_INTERVAL_HOURS,
} from "./config.js";
import { getJstParts, hoursBetween, jstDateKey } from "./time.js";

export const VALID_SLOTS = ["engagement", "value", "affiliate"];

/**
 * Resolve slot from explicit request or current JST hour.
 * Returns null during late night (00:00-05:59 JST) when no slot is requested.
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
 * Decide whether to post, switch affiliate->value (70:30 ratio control), or skip.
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
