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

export const PR_DISCLOSURE = "#PR";
const LEADING_PR_REGEX = /^\s*(?:【\s*PR\s*】|\[\s*PR\s*\]|#PR\b|PR(?![A-Za-z])\s*[|｜:：]?)\s*/i;
const BANNED_COVER_WORDS = /(保存版|必見|徹底解説)/g;

const COVER_RULES =
  "cover: 表紙1枚分。{ kicker: 誰向け・どの場面か（12字以内）, hook: 結論や得られる結果を言い切る見出し（全体8〜18字、\\nで2行まで、1行10字以内、具体的な数字を1つ入れる）, marker: hook の中で一番伝えたい語（hook の部分文字列・6字以内） }。表紙は1メッセージだけ。「保存版」「必見」「徹底解説」は使わない";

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

function isFreeShipping(item = {}) {
  return Boolean(item.isFreeShipping || item.freeShipping || item.postageFlag === 0);
}

function yen(value) {
  const n = Number(value);
  return Number.isFinite(n) ? `${Math.round(n).toLocaleString("ja-JP")}円` : "";
}

function buildSystemPrompt(nicheConfig) {
  const principles = (nicheConfig?.persona?.principles || []).join("\n- ");
  return [
    `あなたは「${nicheConfig?.themeName || "楽天お得・高コスパ日用品＆時短グッズ速報"}」のThreadsアカウント運用者です。`,
    `役割: ${nicheConfig?.persona?.role || "価格・還元・レビュー実績を整理して届けるリサーチャー"}`,
    "厳守ルール:",
    `- ${principles}`,
    `- topicTag は必ず次のいずれか1つのみを返す: ${(nicheConfig?.allowedTopicTags || []).join(", ")}`,
    "- 本文中にハッシュタグ（#〇〇）は入れない",
    "- 絵文字・顔文字・記号の飾り（✓ ◆ ★の連打など）は使わない。1行は短く、改行で読ませる",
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
      `スロット: 昼の図解ノウハウ投稿（value）。テーマ: ${theme}`,
      "要件（Threadsで伸びている図解カルーセルの型に合わせる）:",
      "- parentText: 120〜260文字。1行目は表紙と同じ論点を言い切る20字以内のフック。2行目以降は1行20字前後で改行し、数字・手順・比較の要点を3〜4行。最後の1行で、買い物前などに見返す用途を一言添える。URLやPR表記は一切入れない。",
      `- ${COVER_RULES}`,
      "- points: 中身のページ3枚分。各 { heading: 1枚1メッセージの見出し（14字以内）, figure: そのページの主役になる数字や式（12字以内・不要なら空文字）, note: 補足1〜2文（40字以内） }。3枚とも同じ形の箇条書きにせず、手順・比較・注意点など役割を変える。",
      '- JSON出力形式: { "parentText": "...", "topicTag": "...", "cover": { "kicker": "...", "hook": "...", "marker": "..." }, "points": [ { "heading": "...", "figure": "...", "note": "..." } ] }',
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
        `送料: ${isFreeShipping(item) ? "送料無料" : "送料別/条件付き"}`,
      ].join(" / ")
    : "商品情報なし";

  return [
    `今日は ${dateLabel}（${eventLine} / 季節キーワード: ${seasonLine}）です。`,
    `スロット: 夜の商品紹介（affiliate）。切り口: ${angle}（${ANGLE_DESCRIPTIONS[angle]}）`,
    `対象商品データ: ${itemInfo}`,
    "要件（Threadsで伸びている商品紹介の型に合わせる。本文は短く止め、詳細とリンクは返信に置く）:",
    "- parentText: 100〜220文字。1行目は読者の場面や損得を突く20字以内のフック（【PR】やPRで始めない）。続けて表示価格・実質価格・ポイント倍率・レビュー件数のうち要点の数字を1行ずつ短く2〜3行。最後の行は商品ページを返信に載せている旨の案内。URL・ハッシュタグ・PR表記はコード側で付けるので書かない。",
    "- replyPitch: 60〜160文字。どんな人・場面に向くか、購入前に確認したい点（容量・サイズ・送料条件など）を客観的に。URLや注意書きは書かない。",
    `- ${COVER_RULES}。hook は商品ジャンル＋数字で言い切る（例: 洗剤4個で\\n実質2,624円）。`,
    "- angle_point: 中身ページ1枚分 { heading: こんな人向け・選び方の視点（14字以内）, note: 補足1〜2文（40字以内） }。数字は商品データにあるものだけ使う。",
    "- 未所持品のため「使ってみた」「届いた」等の虚偽体験表現は厳禁。",
    '- JSON出力形式: { "parentText": "...", "replyPitch": "...", "topicTag": "...", "cover": { "kicker": "...", "hook": "...", "marker": "..." }, "angle_point": { "heading": "...", "note": "..." } }',
    feedbackBlock,
  ].join("\n");
}

/**
 * Remove a leading 【PR】/#PR and append a single "#PR" disclosure at the end of the parent post.
 */
export function finalizeAffiliateParent(text = "") {
  const body = String(text)
    .replace(LEADING_PR_REGEX, "")
    .replace(/(^|[\s\u3000])#PR\b/gi, "$1")
    .replace(/【\s*PR\s*】/g, "")
    .replace(/[ \t]+$/gm, "")
    .trim();
  return `${body}\n\n${PR_DISCLOSURE}`;
}

/**
 * Build the self-reply that carries the Rakuten affiliate link with an explicit PR label.
 */
export function buildAffiliateReply(replyPitch, affiliateUrl) {
  const pitch = sanitizeHashtags(replyPitch || "").replace(/#PR\b/gi, "").trim();
  return [pitch, "", "PR｜楽天市場の商品ページ", affiliateUrl, "※価格・ポイント倍率は投稿時点の情報です"]
    .join("\n")
    .trim();
}

function cleanCover(cover = {}, fallback = {}) {
  const hook = String(cover.hook || fallback.hook || "")
    .replace(/\\n/g, "\n")
    .replace(BANNED_COVER_WORDS, "")
    .replace(/[【】]/g, "")
    .trim();
  const marker = String(cover.marker || fallback.marker || "").trim();
  return {
    type: "cover",
    kicker: String(cover.kicker || fallback.kicker || "").replace(BANNED_COVER_WORDS, "").trim().slice(0, 14),
    hook,
    marker: marker && hook.replace(/\n/g, "").includes(marker) ? marker : "",
  };
}

function legacySlideToPoint(slide = {}) {
  const bullets = Array.isArray(slide.bullets) ? slide.bullets.filter(Boolean) : [];
  return {
    heading: slide.title || slide.heading || "",
    figure: slide.figure || "",
    note: slide.note || [...bullets, slide.highlight].filter(Boolean).join("。"),
  };
}

function toPointSlides(points = []) {
  return points
    .filter((p) => p && (p.heading || p.note))
    .map((p, i) => ({
      type: "point",
      number: i + 1,
      heading: String(p.heading || "").trim(),
      figure: String(p.figure || "").trim(),
      note: String(p.note || "").trim(),
    }));
}

/**
 * Deterministic, data-only pages for an affiliate item (price breakdown and reviews).
 */
export function buildItemFactPoints(item = {}) {
  const points = [];
  const price = Number(item.itemPrice);
  const effective = Number(item.effectivePrice ?? item.itemPrice);
  const rate = Number(item.pointRate ?? 1);
  const shipping = isFreeShipping(item) ? "送料無料" : "送料は別途確認";

  if (Number.isFinite(price) && price > 0) {
    const hasDiscount = Number.isFinite(effective) && effective < price;
    points.push({
      heading: hasDiscount ? "ポイント込みの実質価格" : "表示価格",
      figure: hasDiscount ? `実質${yen(effective)}` : yen(price),
      note: hasDiscount
        ? `表示${yen(price)}・ポイント${rate}倍で計算。${shipping}。`
        : `ポイント${rate}倍。${shipping}。`,
    });
  }

  const reviewCount = Number(item.reviewCount || 0);
  if (reviewCount > 0) {
    const avg = Number(item.reviewAverage);
    points.push({
      heading: "レビューの数と評価",
      figure: Number.isFinite(avg) && avg > 0 ? `★${avg.toFixed(2).replace(/0$/, "")}` : `${reviewCount.toLocaleString("ja-JP")}件`,
      note: `${reviewCount.toLocaleString("ja-JP")}件のレビュー（投稿時点）。低評価の理由も購入前に確認を。`,
    });
  }

  return points;
}

function affiliateCoverFallback(item = {}) {
  const effective = Number(item.effectivePrice ?? item.itemPrice);
  return {
    kicker: "楽天でまとめ買いするなら",
    hook: Number.isFinite(effective) ? `この量で\n実質${yen(effective)}` : "買う前に\n単価を確認",
    marker: Number.isFinite(effective) ? `実質${yen(effective)}` : "単価",
  };
}

/**
 * Assemble carousel slides: one-message cover, content points, and a single-CTA last page.
 */
export function buildCarouselSlides({ slot, parsed = {}, item = null } = {}) {
  if (slot === "affiliate") {
    const anglePoint = parsed.angle_point || parsed.anglePoint || null;
    const legacy = Array.isArray(parsed.slides) ? parsed.slides.map(legacySlideToPoint) : [];
    const points = toPointSlides([
      ...buildItemFactPoints(item || {}),
      ...(anglePoint ? [{ heading: anglePoint.heading, note: anglePoint.note }] : legacy.slice(-1)),
    ]).slice(0, 3);
    return [
      cleanCover(parsed.cover, affiliateCoverFallback(item || {})),
      ...points,
      {
        type: "cta",
        kicker: "最後に",
        headline: "商品ページは\n返信欄に載せています",
        marker: "返信欄",
        note: "価格・ポイント倍率は投稿時点の情報です。最新の条件は商品ページで確認を。",
      },
    ];
  }

  if (slot === "value") {
    const rawPoints = Array.isArray(parsed.points)
      ? parsed.points
      : (Array.isArray(parsed.slides) ? parsed.slides : []).map(legacySlideToPoint);
    const points = toPointSlides(rawPoints).slice(0, 3);
    if (points.length === 0) return [];
    const firstLegacy = Array.isArray(parsed.slides) ? parsed.slides[0] : null;
    const cover = cleanCover(parsed.cover, {
      kicker: "買い物の前に",
      hook: firstLegacy?.title || points[0].heading,
      marker: "",
    });
    return [
      cover,
      ...points,
      {
        type: "cta",
        kicker: "まとめ",
        recap: points.map((p) => p.heading),
        band: "買い物の前に見返せるよう\n保存しておくと便利です",
      },
    ];
  }

  return [];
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
      max_completion_tokens: 1200,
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

    const sanitized = sanitizeHashtags(parsed.parentText || "");
    const parentText = slot === "affiliate" ? finalizeAffiliateParent(sanitized) : sanitized;
    const replyText =
      slot === "affiliate" && item?.affiliateUrl
        ? buildAffiliateReply(parsed.replyPitch || "", item.affiliateUrl)
        : "";
    const topicTag = String(parsed.topicTag || "").trim();
    const slides = buildCarouselSlides({ slot, parsed, item });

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
