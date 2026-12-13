import {
  JACCARD_THRESHOLD,
  MAX_POST_LEN,
  PREFIX_MATCH_LEN,
  RECENT_SIMILARITY_LIMIT,
} from "./config.js";
import { getJstParts } from "./time.js";

const WEEKDAYS = ["日", "月", "火", "水", "木", "金", "土"];
const URL_REGEX = /https?:\/\/\S+/i;
const RAKUTEN_AFFILIATE_URL_REGEX = /https?:\/\/(hb\.afl\.rakuten\.co\.jp|a\.r10\.to)\//i;
const PR_REGEX = /(【PR】|#PR\b)/i;
const LEADING_PR_REGEX = /^\s*(?:【\s*PR\s*】|#PR\b|PR(?![A-Za-z]))/i;
const WEEKDAY_MENTION_REGEX = /([月火水木金土日])曜(?:日)?/g;

/**
 * Strip all hashtags except #PR while preserving line structure.
 */
export function sanitizeHashtags(text = "") {
  return String(text)
    .replace(/(^|[\s\u3000])#([^\s#]+)/g, (_match, prefix, tag) =>
      /^pr$/i.test(tag) ? `${prefix}#PR` : ""
    )
    .replace(/[ \t]{2,}/g, " ")
    .replace(/[ \t]+$/gm, "")
    .trim();
}

function normalizeForSimilarity(text = "") {
  return String(text).replace(/\s+/g, "");
}

function charBigrams(normText) {
  const set = new Set();
  for (let i = 0; i < normText.length - 1; i += 1) {
    set.add(normText.slice(i, i + 2));
  }
  return set;
}

function jaccardSimilarity(aSet, bSet) {
  if (aSet.size === 0 && bSet.size === 0) return 0;
  let intersection = 0;
  for (const item of aSet) {
    if (bSet.has(item)) intersection += 1;
  }
  const union = aSet.size + bSet.size - intersection;
  return union === 0 ? 0 : intersection / union;
}

function checkWeekdayConsistency(text, now) {
  const errors = [];
  const { weekday } = getJstParts(now);
  const todayChar = WEEKDAYS[weekday];
  const tomorrowChar = WEEKDAYS[(weekday + 1) % 7];

  for (const match of text.matchAll(WEEKDAY_MENTION_REGEX)) {
    const [fullMatch, dayChar] = match;
    const idx = match.index ?? 0;
    const contextBefore = text.slice(Math.max(0, idx - 8), idx);

    if (dayChar !== todayChar && dayChar !== tomorrowChar) {
      errors.push(
        `曜日矛盾: 本日は${todayChar}曜（翌日${tomorrowChar}曜）ですが「${fullMatch}」が含まれています`
      );
    } else if (dayChar === tomorrowChar && /(今日|きょう|本日)/.test(contextBefore)) {
      errors.push(`曜日矛盾: 「今日」と翌日「${fullMatch}」が矛盾しています`);
    }
  }
  return errors;
}

function hasThreeOrMoreListedItems(text) {
  return String(text)
    .split(/[。！!?？\n]+/)
    .some((chunk) => {
      const items = chunk
        .split(/[、・]/)
        .map((part) => part.trim())
        .filter(Boolean)
        .filter((part) => !/^(どっち|どちら)/.test(part));
      return items.length >= 3;
    });
}

function engagementDraftErrors(parent) {
  const errors = [];
  if (parent.length < 70) {
    errors.push(`engagement スロットは70文字以上で書いてください (${parent.length}文字)`);
  }
  if (!/\n\s*\n/.test(parent)) {
    errors.push("engagement スロットは段落の間に空行を1つ入れてください");
  }
  if (!/[？?]\s*$/.test(parent)) {
    errors.push("engagement スロットは末尾を問いかけ（？または?）で締めてください");
  }
  const questionCount = (parent.match(/[？?]/g) || []).length;
  if (questionCount >= 2) {
    errors.push("engagement スロットの疑問符（？または?）は末尾の1回だけにしてください");
  }
  for (const line of parent.split(/\r?\n/)) {
    const length = line.trim().length;
    if (length >= 60) {
      errors.push(
        `engagement スロットの1段落が60字以上です (${length}文字)。改行して1行60字未満にしてください`
      );
      break;
    }
  }
  if (/どっち|どちら/.test(parent) && hasThreeOrMoreListedItems(parent)) {
    errors.push("3つ以上の選択肢を並べた投稿で「どっち」「どちら」は使えません。「どれ」を使ってください");
  }
  return errors;
}

/**
 * Deterministic quality gate for generated Threads posts across all 3 slots.
 */
export function validatePostDraft({
  slot,
  parentText = "",
  replyText = "",
  topicTag = "",
  now = new Date(),
  recentPosts = [],
  nicheConfig = {},
} = {}) {
  const errors = [];
  const parent = String(parentText || "").trim();
  const reply = String(replyText || "").trim();
  const combined = `${parent}\n${reply}`;

  if (!parent) {
    errors.push("親投稿が空です");
  } else if (parent.length > MAX_POST_LEN) {
    errors.push(`親投稿が ${MAX_POST_LEN} 文字を超えています (${parent.length}文字)`);
  }

  if (reply.length > MAX_POST_LEN) {
    errors.push(`リプライが ${MAX_POST_LEN} 文字を超えています (${reply.length}文字)`);
  }

  const allowedTags = Array.isArray(nicheConfig?.allowedTopicTags)
    ? nicheConfig.allowedTopicTags
    : [];
  if (!topicTag || !allowedTags.includes(topicTag)) {
    errors.push(`topicTag「${topicTag}」が許可リスト (${allowedTags.join(", ")}) に含まれていません`);
  }

  for (const phrase of nicheConfig?.bannedPhrases || []) {
    if (phrase && combined.includes(phrase)) {
      errors.push(`禁止フレーズ「${phrase}」が含まれています`);
    }
  }

  for (const phrase of nicheConfig?.fabricatedExperiencePhrases || []) {
    if (phrase && combined.includes(phrase)) {
      errors.push(`未所持品の虚偽体験フレーズ「${phrase}」が含まれています`);
    }
  }

  errors.push(...checkWeekdayConsistency(combined, now));

  const curNorm = normalizeForSimilarity(parent);
  const curBigrams = charBigrams(curNorm);
  for (const prev of (recentPosts || []).slice(0, RECENT_SIMILARITY_LIMIT)) {
    const prevRaw = prev?.parentText || prev?.hook || prev?.text || "";
    const prevNorm = normalizeForSimilarity(prevRaw);
    if (!prevNorm) continue;

    if (
      curNorm.length >= PREFIX_MATCH_LEN &&
      prevNorm.length >= PREFIX_MATCH_LEN &&
      curNorm.slice(0, PREFIX_MATCH_LEN) === prevNorm.slice(0, PREFIX_MATCH_LEN)
    ) {
      errors.push(`先頭${PREFIX_MATCH_LEN}文字が直近投稿と重複しています`);
      break;
    }

    const sim = jaccardSimilarity(curBigrams, charBigrams(prevNorm));
    if (sim >= JACCARD_THRESHOLD) {
      errors.push(`直近投稿との2-gram類似度が高すぎます (${sim.toFixed(2)} >= ${JACCARD_THRESHOLD})`);
      break;
    }
  }

  if (slot === "affiliate") {
    if (URL_REGEX.test(parent)) {
      errors.push("アフィリエイト親投稿にURLを直貼りすることは禁止です");
    }
    if (LEADING_PR_REGEX.test(parent)) {
      errors.push("アフィリエイト親投稿の冒頭に【PR】やPRを置かないでください（本文末尾の #PR で表示します）");
    }
    if (!PR_REGEX.test(parent)) {
      errors.push("アフィリエイト親投稿に広告表示（#PR）が必要です");
    }
    if (!/(^|[\s｜|])(?:#PR|PR)(?![A-Za-z])/.test(reply)) {
      errors.push("アフィリエイトリプライに広告表示（PR）が必要です");
    }
    if (!/\d/.test(parent)) {
      errors.push("アフィリエイト親投稿には価格・還元率・評価などの具体的な数字が必要です");
    }
    if (!RAKUTEN_AFFILIATE_URL_REGEX.test(reply)) {
      errors.push("アフィリエイトリプライに正規楽天アフィリエイトURL（hb.afl.rakuten.co.jp または a.r10.to）が必要です");
    }
  } else {
    if (URL_REGEX.test(combined)) {
      errors.push(`${slot} スロットにURLを含めることは禁止です`);
    }
    if (PR_REGEX.test(combined)) {
      errors.push(`${slot} スロットにPR表記を含めることは禁止です`);
    }
    if (slot === "engagement") {
      errors.push(...engagementDraftErrors(parent));
    }
    if (slot === "value" && !/[？?]\s*$/.test(parent)) {
      errors.push("value スロットは読者が答えやすい問いかけ（？で終わる1行）で締めてください");
    }
  }

  return { ok: errors.length === 0, errors };
}
