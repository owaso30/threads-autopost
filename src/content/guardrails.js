/**
 * @fileoverview 生成された投稿下書きに対する決定論的品質ゲート（ガードレール）モジュール。
 *
 * 責務:
 * - ハッシュタグスパムの自動除去（`#PR` のみ残存）
 * - 文字数上限（500字）、許可 `topicTag`、禁止/虚偽体験フレーズ、JST 曜日整合性、直近投稿との重複・2-gram 類似度検査
 * - スロット別ルール検証:
 *   - `affiliate`: 親投稿 URL 禁止・冒頭 PR 禁止・末尾 `#PR` 必須・数字必須・リプライの正規楽天 URL と PR 表示必須
 *   - `engagement`: 70字以上・空行必須・1行60字未満・3択以上で「どっち/どちら」禁止・丁寧な「です・ます」調・`closingTone`（`question`: 末尾1問 / `statement`: 問いかけ禁止）
 *   - `value`: URL/PR 禁止・丁寧な「です・ます」調・AI 説教調フレーズ禁止・`closingTone`（`question`: 末尾1問 / `statement`: 問いかけ禁止）
 *
 * 注意点:
 * - `generate.js` の自動リトライ機構はこのモジュールが返す日本語エラー配列をそのまま修正フィードバックとして LLM へ渡す。
 */

import {
  JACCARD_THRESHOLD,
  MAX_POST_LEN,
  PREFIX_MATCH_LEN,
  RECENT_SIMILARITY_LIMIT,
} from "../core/config.js";
import { getJstParts, WEEKDAYS_JA } from "../core/time.js";

const URL_REGEX = /https?:\/\/\S+/i;
const RAKUTEN_AFFILIATE_URL_REGEX = /https?:\/\/(hb\.afl\.rakuten\.co\.jp|a\.r10\.to)\//i;
const PR_REGEX = /(【PR】|#PR\b)/i;
const LEADING_PR_REGEX = /^\s*(?:【\s*PR\s*】|#PR\b|PR(?![A-Za-z]))/i;
const WEEKDAY_MENTION_REGEX = /([月火水木金土日])曜(?:日)?/g;

/**
 * `#PR` 以外のハッシュタグを本文から除去し、行構造を維持したまま整形する。
 *
 * @param {string} [text=""] - 整形対象テキスト
 * @returns {string} サニタイズ済みテキスト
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
  const todayChar = WEEKDAYS_JA[weekday];
  const tomorrowChar = WEEKDAYS_JA[(weekday + 1) % 7];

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

const CASUAL_QUESTION_REGEX =
  /(?:してる|やってる|使ってる|買ってる|選んでる|迷ってる|見てる|残ってる|余ってる|止めてる|比べてない|思い込んでない|思ってない|どう|どっち|どれ|いい|かな|だっけ|っけ|なの|派)[？?]$/;
const POLITE_QUESTION_END_REGEX = /(?:です|ます|ません|でしょう|ましょう|でした|ました)か[？?]\s*$/;
const CASUAL_END_REGEX =
  /(?:だよ|だね|だよね|かも|しないで|見ないで|決めないで|選ばないで|買わないで|(?<!ま)しよう|見よう|比べよう|選ぼう|やってみて|てみて|してる|やってる|使ってる|買ってる|選んでる|迷ってる|見てる|残ってる|余ってる|減ってる|増えてる)[。！!]?$/;
const AI_PREACHY_PHRASES = [
  "今日からは",
  "今日からできる",
  "が大切です",
  "が重要です",
  "失敗しないコツ",
  "失敗しないために",
  "損しないコツ",
  "損しないために",
  "見送りがち",
  "買い直しが増える",
  "決めないで",
];

function humanToneErrors(parent) {
  const errors = [];
  for (const phrase of AI_PREACHY_PHRASES) {
    if (parent.includes(phrase)) {
      errors.push(`AI的・説教調の表現（「${phrase}」）は使わず、生活者の感覚的な共感で書いてください`);
    }
  }

  const chunks = String(parent)
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean)
    .flatMap((line) => line.split(/(?<=[。！!？?])/))
    .map((chunk) => chunk.trim())
    .filter(Boolean);

  for (const chunk of chunks) {
    if (/[？?]$/.test(chunk)) {
      if (CASUAL_QUESTION_REGEX.test(chunk) || !POLITE_QUESTION_END_REGEX.test(chunk)) {
        errors.push(`質問はタメ口ではなく丁寧な「です・ます」調（〜ですか？／〜ますか？／〜ませんか？／〜でしょうか？）にしてください（「${chunk}」）`);
        break;
      }
    } else if (CASUAL_END_REGEX.test(chunk)) {
      errors.push(`タメ口・勧誘調（「${chunk}」）は禁止です。体言止め以外は丁寧な「です・ます」調で書いてください`);
      break;
    }
  }

  if (/[？?]\s*$/.test(parent) && !POLITE_QUESTION_END_REGEX.test(parent)) {
    const msg = "末尾の質問は「〜ですか？」「〜ますか？」「〜ませんか？」「〜でしょうか？」の丁寧な口調にしてください";
    if (!errors.some((e) => e.includes("丁寧な"))) {
      errors.push(msg);
    }
  }
  return errors;
}

const STATEMENT_QUESTION_END_REGEX = /(?:ですか|でしょうか|ますか|ませんか|でしたか|ましたか)$/;
const QUESTION_SOLICIT_REGEX =
  /(?:教えてください|教えてほしい|教えてもらえ|聞かせてください|コメントで教えて|リプで教えて|返信で教えて)/;

function closingToneErrors(parent, { slot, closingTone = "question" } = {}) {
  const errors = [];
  const questionCount = (parent.match(/[？?]/g) || []).length;

  if (closingTone === "statement") {
    if (questionCount > 0) {
      errors.push(
        `${slot} スロット（非問いかけモード）では疑問符（？・?）を使わず、言い切りや共感の「です・ます」調で締めてください`
      );
    }
    if (QUESTION_SOLICIT_REGEX.test(parent)) {
      errors.push(
        `${slot} スロット（非問いかけモード）では「教えてください」「聞かせてください」等の質問誘導表現を使わないでください`
      );
    }
    const chunks = String(parent)
      .split(/\r?\n/)
      .map((line) => line.trim())
      .filter(Boolean)
      .flatMap((line) => line.split(/(?<=[。！!？?])/))
      .map((chunk) => chunk.replace(/[。！!\s]+$/, "").trim())
      .filter(Boolean);
    if (chunks.some((chunk) => STATEMENT_QUESTION_END_REGEX.test(chunk))) {
      errors.push(
        `${slot} スロット（非問いかけモード）では「〜ですか」「〜でしょうか」「〜ませんか」等の問いかけ表現を使わないでください`
      );
    }
    return errors;
  }

  if (!/[？?]\s*$/.test(parent)) {
    errors.push(
      slot === "value"
        ? "value スロットは読者が答えやすい問いかけ（？で終わる1行）で締めてください"
        : "engagement スロットは末尾を問いかけ（？または?）で締めてください"
    );
  }
  if (questionCount >= 2) {
    errors.push(`${slot} スロットの疑問符（？または?）は末尾の1回だけにしてください`);
  }
  return errors;
}

function engagementDraftErrors(parent) {
  const errors = [];
  // 短すぎる1行投稿は会話が生まれにくいため、70字以上＋空行区切りを強制する
  if (parent.length < 70) {
    errors.push(`engagement スロットは70文字以上で書いてください (${parent.length}文字)`);
  }
  if (!/\n\s*\n/.test(parent)) {
    errors.push("engagement スロットは段落の間に空行を1つ入れてください");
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
 * 全 3 スロット共通およびスロット固有の決定論的品質ゲートを実行する。
 *
 * @param {Object} [params={}] - 検証対象の下書きデータ・直近投稿履歴・ジャンル設定
 * @returns {{ ok: boolean, errors: Array<string> }} 検証結果と修正指摘一覧
 */
export function validatePostDraft({
  slot,
  parentText = "",
  replyText = "",
  topicTag = "",
  closingTone = "question",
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

  // 直近投稿とのネタ被り・定型文ループを2-gram Jaccard類似度と先頭一致でブロックする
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
    // 親投稿のリーチ低下を防ぐため、URL は自己リプライへ分離し、親投稿末尾に #PR のみを置く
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
      errors.push(...closingToneErrors(parent, { slot, closingTone }));
      errors.push(...humanToneErrors(parent));
    }
    if (slot === "value") {
      errors.push(...closingToneErrors(parent, { slot, closingTone }));
      errors.push(...humanToneErrors(parent));
    }
  }

  return { ok: errors.length === 0, errors };
}
