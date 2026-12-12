import OpenAI from "openai";
import { OPENAI_MODEL } from "./config.js";
import { sanitizeHashtags, validatePostDraft } from "./guardrails.js";
import { formatJstDateLabel } from "./time.js";

export const AFFILIATE_ANGLES = [
  "deal_math",
  "failure_avoid",
  "event_rush",
  "qol_upgrade",
];

const ANGLE_DESCRIPTIONS = {
  deal_math: "実質価格・ポイント還元・1回/1個あたり単価の計算で得する理由を明確に伝える切り口",
  failure_avoid: "安物買いや在庫切れ・選び方の失敗をレビュー件数・評価実績データで回避する切り口",
  event_rush: "本日の楽天イベント・ポイントアップ倍率を活かしてまとめ買いする最適タイミングを伝える切り口",
  qol_upgrade: "家事の手間や補充ストレスを数値・仕様ベースで減らせる高コスパ日用品として紹介する切り口",
};

/**
 * Rotate affiliate angle based on recent affiliate posts.
 */
export function selectAffiliateAngle(recentPosts = []) {
  const lastAff = (recentPosts || []).find(
    (p) => p?.slot === "affiliate" && AFFILIATE_ANGLES.includes(p?.angle)
  );
  if (!lastAff) return AFFILIATE_ANGLES[0];
  const idx = AFFILIATE_ANGLES.indexOf(lastAff.angle);
  return AFFILIATE_ANGLES[(idx + 1) % AFFILIATE_ANGLES.length];
}

function pickTheme(themes = [], recentPosts = []) {
  if (!Array.isArray(themes) || themes.length === 0) return "暮らしと日用品のコスパ改善";
  const recentTexts = (recentPosts || [])
    .slice(0, 10)
    .map((p) => p?.theme || p?.parentText || "")
    .join(" ");
  const unused = themes.filter((t) => !recentTexts.includes(t.slice(0, 10)));
  const pool = unused.length > 0 ? unused : themes;
  return pool[Math.floor(Math.random() * pool.length)];
}

function buildSystemPrompt(nicheConfig) {
  const principles = (nicheConfig?.persona?.principles || []).join("\n- ");
  return [
    `あなたは「${nicheConfig?.themeName || "楽天お得・高コスパ日用品＆時短グッズ速報"}」のThreadsアカウント運用者です。`,
    `役割: ${nicheConfig?.persona?.role || "価格・還元・レビュー実績を整理して届けるリサーチャー"}`,
    "厳守ルール:",
    `- ${principles}`,
    `- topicTag は必ず次のいずれか1つのみを返す: ${(nicheConfig?.allowedTopicTags || []).join(", ")}`,
    "- 本文中にハッシュタグ（#〇〇）は入れない（#PRのみ例外）",
    "- 禁止フレーズ・未所持品の虚偽体験フレーズ（「実際に使ってみたら」「昨日届いた」等）は絶対に使わない",
    "- 出力は必ず有効な JSON オブジェクトのみ",
  ].join("\n");
}

function buildUserPrompt({ slot, nicheConfig, eventInfo, item, angle, now, recentPosts, feedback }) {
  const dateLabel = formatJstDateLabel(now);
  const eventLine = eventInfo?.eventSummary || "通常日";
  const seasonLine = (eventInfo?.monthSeasonKeywords || []).join("・");
  const feedbackBlock = feedback?.length
    ? `\n【前回の修正指示（必ずすべて解消すること）】\n- ${feedback.join("\n- ")}`
    : "";

  if (slot === "engagement") {
    const theme = pickTheme(nicheConfig?.engagementThemes, recentPosts);
    return [
      `今日は ${dateLabel}（${eventLine} / 季節キーワード: ${seasonLine}）です。`,
      `スロット: 朝の会話・2択問いかけ投稿（engagement）。テーマ: ${theme}`,
      "要件:",
      "- parentText: 100〜220文字。1行目で興味を引くフック＋2択または読者が答えやすい問いかけ（必ず「？」を含める）。",
      "- URLやPR表記は一切入れない。",
      '- JSON出力形式: { "parentText": "...", "topicTag": "..." }',
      feedbackBlock,
    ].join("\n");
  }

  if (slot === "value") {
    const theme = pickTheme(nicheConfig?.valueThemes, recentPosts);
    return [
      `今日は ${dateLabel}（${eventLine} / 季節キーワード: ${seasonLine}）です。`,
      `スロット: 昼の保存・図解ノウハウ投稿（value）。テーマ: ${theme}`,
      "要件:",
      "- parentText: 180〜320文字。具体的数値・手順・比較ポイントを整理し、保存したくなる実用情報にする。",
      "- URLやPR表記は一切入れない。",
      "- slides: カルーセル図解用データ 2〜3枚分。各要素は { title, badge, bullets (2〜3項目), highlight }。",
      '- JSON出力形式: { "parentText": "...", "topicTag": "...", "slides": [ { "title": "...", "badge": "...", "bullets": ["..."], "highlight": "..." } ] }',
      feedbackBlock,
    ].join("\n");
  }

  const itemInfo = item
    ? [
        `商品名: ${item.itemName}`,
        `ショップ: ${item.shopName || "楽天市場"}`,
        `表示価格: ${item.itemPrice}円`,
        `実質価格目安: ${item.effectivePrice ?? item.itemPrice}円`,
        `ポイント倍率: ${item.pointRate ?? 1}倍`,
        `レビュー評価: ${item.reviewAverage ?? "-"} (${item.reviewCount ?? 0}件)`,
        `送料: ${item.postageFlag === 1 || item.freeShipping ? "送料無料" : "送料別/条件付き"}`,
      ].join(" / ")
    : "商品情報なし";

  return [
    `今日は ${dateLabel}（${eventLine} / 季節キーワード: ${seasonLine}）です。`,
    `スロット: 夜のアフィリエイト商品紹介（affiliate）。切り口: ${angle}（${ANGLE_DESCRIPTIONS[angle]}）`,
    `対象商品データ: ${itemInfo}`,
    "要件:",
    "- parentText: 150〜320文字。必ず先頭を「【PR】」で始め、価格・実質価格・ポイント倍率・レビュー件数等の具体的な数字を明記する。URLは絶対に含めない。",
    "- replyPitch: 80〜200文字。リプライに載せる補足ポイント（URLや注意書きはコード側で末尾に付与するため書かない）。",
    "- 未所持品のため「使ってみた」「届いた」等の虚偽体験表現は厳禁。",
    "- slides: カルーセル図解用データ 2枚分。各要素は { title, badge, bullets (2〜3項目), highlight }。",
    '- JSON出力形式: { "parentText": "...", "replyPitch": "...", "topicTag": "...", "slides": [ { "title": "...", "badge": "...", "bullets": ["..."], "highlight": "..." } ] }',
    feedbackBlock,
  ].join("\n");
}

function buildAffiliateReply(replyPitch, affiliateUrl) {
  const pitch = sanitizeHashtags(replyPitch || "");
  return `${pitch}\n\n詳細はこちら⤵️\n${affiliateUrl}\n※価格・ポイント倍率は投稿時点の情報です`;
}

/**
 * Generate a validated post draft for engagement, value, or affiliate slot.
 * Supports dependency-injected openaiClient for offline testing.
 */
export async function generatePostDraft({
  slot,
  nicheConfig,
  eventInfo = {},
  item = null,
  recentPosts = [],
  now = new Date(),
  openaiClient = null,
} = {}) {
  const client = openaiClient || new OpenAI({ apiKey: process.env.OPENAI_API_KEY });
  const angle = slot === "affiliate" ? selectAffiliateAngle(recentPosts) : null;
  const systemPrompt = buildSystemPrompt(nicheConfig);

  let feedback = [];
  let lastErrors = [];

  for (let attempt = 1; attempt <= 3; attempt += 1) {
    const userPrompt = buildUserPrompt({
      slot,
      nicheConfig,
      eventInfo,
      item,
      angle,
      now,
      recentPosts,
      feedback,
    });

    const completion = await client.chat.completions.create({
      model: OPENAI_MODEL,
      response_format: { type: "json_object" },
      max_completion_tokens: 900,
      messages: [
        { role: "system", content: systemPrompt },
        { role: "user", content: userPrompt },
      ],
    });

    const raw = completion?.choices?.[0]?.message?.content || "{}";
    let parsed;
    try {
      parsed = JSON.parse(raw);
    } catch {
      lastErrors = ["OpenAI 応答が有効な JSON ではありません"];
      feedback = lastErrors;
      continue;
    }

    const parentText = sanitizeHashtags(parsed.parentText || "");
    const replyText =
      slot === "affiliate" && item?.affiliateUrl
        ? buildAffiliateReply(parsed.replyPitch || "", item.affiliateUrl)
        : "";
    const topicTag = String(parsed.topicTag || "").trim();
    const slides = Array.isArray(parsed.slides) ? parsed.slides : [];

    const validation = validatePostDraft({
      slot,
      parentText,
      replyText,
      topicTag,
      item,
      now,
      recentPosts,
      nicheConfig,
    });

    if (validation.ok) {
      return {
        slot,
        angle,
        parentText,
        replyText,
        topicTag,
        slides,
        attempts: attempt,
      };
    }

    lastErrors = validation.errors;
    feedback = validation.errors;
  }

  throw new Error(`ガードレール検証に3回失敗しました (${slot}): ${lastErrors.join(" / ")}`);
}
