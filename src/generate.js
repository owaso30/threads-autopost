import OpenAI from "openai";
import { OPENAI_MODEL } from "./config.js";
import { sanitizeHashtags, validatePostDraft } from "./guardrails.js";
import { formatJstDateLabel, getJstParts } from "./time.js";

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
      `スロット: 昼のお得ノウハウ投稿（value）。テーマ: ${theme}`,
      "要件（Threadsで伸びている楽天お得系アカウントの文章だけの投稿の型に合わせる。画像は付けない）:",
      "- parentText: 90〜170文字。1行目は思い込みや損を突く20字以内のフック（例: 大容量＝お得、って思い込んでない？）。",
      "- 2行目以降は1行15〜25字で改行し、段落の間は空行を1つ入れる。中身は具体例1つ（数字は「例えば」「計算例」と分かる書き方）と、今日からできる見方を1つだけ。箇条書きの記号は使わない。",
      "- 最後の1行は読者が一言で返信できる2択の問いかけで終える（例: みんなは大容量派？小さい方派？）。必ず「？」で終える。",
      "- 自分や家族が買った・使ったという体験談は書かない。URLやPR表記は一切入れない。",
      "- 数字は楽天の公式ルールとして広く知られたものか、計算例であることが分かる書き方だけにする。",
      '- JSON出力形式: { "parentText": "...", "topicTag": "..." }',
      feedbackBlock,
    ].join("\n");
  }

  const itemInfo = item
    ? [
        `商品名: ${item.itemName}`,
        `ショップ: ${item.shopName || "楽天市場"}`,
        `表示価格: ${item.itemPrice}円`,
        Number(item.pointRate ?? 1) >= 2
          ? `実質価格目安: ${item.effectivePrice ?? item.itemPrice}円`
          : "実質価格: 通常ポイントのみなので実質価格は書かず表示価格で伝える",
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
    "- cover: { kicker: 誰向け・どの場面か（12字以内）, lead: 表紙1行目。商品ジャンルを短く言い、2行目の価格（「実質◯円」または「◯円」）につながる形（10字以内・末尾は「が」「で」など。例: 大容量の洗剤が） }。2行目の価格はコード側で入れるので書かない。",
    "- fit_checks: こんな人に向いているかのチェック項目を3つ（各20字以内・数字を使わない・客観的な用途や場面で書く）。",
    "- 数字は上の商品データにあるものだけを使う（価格・倍率・件数・評価・商品名に含まれる数量）。",
    "- 未所持品のため「使ってみた」「届いた」等の虚偽体験表現は厳禁。",
    '- JSON出力形式: { "parentText": "...", "replyPitch": "...", "topicTag": "...", "cover": { "kicker": "...", "lead": "..." }, "fit_checks": ["...", "...", "..."] }',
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

function cleanText(value = "", max = 40) {
  return String(value || "")
    .replace(/\\n/g, "\n")
    .replace(BANNED_COVER_WORDS, "")
    .replace(/[【】]/g, "")
    .trim()
    .slice(0, max);
}

function numberTokens(text = "") {
  return [...String(text).matchAll(/\d[\d,]*(?:\.\d+)?/g)].map((m) => m[0].replace(/,/g, ""));
}

function formatRating(avg) {
  const n = Number(avg);
  return Number.isFinite(n) && n > 0 ? n.toFixed(2).replace(/0$/, "") : "";
}

/**
 * Parse a pack quantity such as "4個セット" / "24本入" / "×3袋" from the item name.
 */
export function parsePackQuantity(itemName = "") {
  const text = String(itemName).replace(/[０-９]/g, (d) => String.fromCharCode(d.charCodeAt(0) - 0xfee0));
  const patterns = [
    /(\d{1,3})\s*(個|本|袋|枚|ロール|パック|箱|缶|足|組|セット)\s*(?:セット|入り?|組|パック)/,
    /[×xX]\s*(\d{1,3})\s*(個|本|袋|パック|箱|缶|セット)/,
    /(\d{1,3})\s*(個|本|袋|パック|箱|缶)セット/,
    /(?:^|[\s　])(\d{1,3})\s*(個|本|袋|ロール|缶|箱)(?=$|[\s　])/,
  ];
  for (const re of patterns) {
    const m = re.exec(text);
    if (m) {
      const count = Number(m[1]);
      const unit = m[2] === "セット" ? "セット" : m[2];
      if (count >= 2 && count <= 200) return { count, unit };
    }
  }
  return null;
}

/**
 * Parse an explicit volume or weight such as "1080ml" / "1.5L" / "500g".
 * Uses the item name first, then the caption. Returns null when neither has a unit.
 */
export function parseCapacity(itemName = "", itemCaption = "") {
  const match = (source) => {
    const text = String(source)
      .replace(/[０-９]/g, (d) => String.fromCharCode(d.charCodeAt(0) - 0xfee0))
      .replace(/[ｍＭ]/g, "m")
      .replace(/[ｌＬ]/g, "l")
      .replace(/[ｇＧ]/g, "g")
      .replace(/[ｋＫ]/g, "k")
      .replace(/[ｃＣ]/g, "c");
    const found = /(\d+(?:\.\d+)?)\s*(ml|kg|cc|g|l)(?![a-z])/i.exec(text);
    if (!found) return null;
    const amount = found[1];
    const raw = found[2].toLowerCase();
    const unit = raw === "l" ? "L" : raw;
    return { amount, unit, label: `${amount}${unit}` };
  };
  return match(itemName) || match(itemCaption);
}

/**
 * Deterministic price facts derived only from Rakuten item data.
 */
export function buildItemFacts(item = {}) {
  const price = Math.round(Number(item.itemPrice) || 0);
  const effectiveRaw = Math.round(Number(item.effectivePrice ?? item.itemPrice) || 0);
  const effective = effectiveRaw > 0 && effectiveRaw <= price ? effectiveRaw : price;
  const rate = Math.max(1, Number(item.pointRate ?? 1) || 1);
  const points = Math.max(0, price - effective);
  const hasDiscount = points > 0 && rate >= 2;
  const pack = parsePackQuantity(item.itemName);
  const unitPrice = pack ? Math.round((hasDiscount ? effective : price) / pack.count) : null;
  const reviewCount = Math.round(Number(item.reviewCount) || 0);
  return {
    price,
    effective,
    rate,
    points,
    pack,
    unitPrice,
    reviewCount,
    rating: formatRating(item.reviewAverage),
    freeShipping: isFreeShipping(item),
    hasDiscount,
  };
}

/**
 * Numbers in generated text must come from item data, its name, the date or the event summary.
 */
export function findUnsupportedNumbers(text = "", { item = {}, eventInfo = {}, now = new Date() } = {}) {
  const f = buildItemFacts(item || {});
  const { month, day, year } = getJstParts(now);
  const allowed = new Set(
    [
      f.price,
      f.effective,
      f.rate,
      f.points,
      f.reviewCount,
      f.unitPrice,
      f.pack?.count,
      f.rating,
      Number(item?.reviewAverage) || "",
      month,
      day,
      year,
      1,
      ...numberTokens(item?.itemName),
      ...numberTokens(eventInfo?.eventSummary),
    ]
      .filter((v) => v !== null && v !== undefined && v !== "")
      .map((v) => String(v).replace(/,/g, ""))
  );
  const stripped = String(text).replace(/https?:\/\/\S+/g, "");
  return [...new Set(numberTokens(stripped).filter((n) => !allowed.has(n) && !allowed.has(String(Number(n)))))];
}

export function cleanProductName(itemName = "") {
  return String(itemName)
    .replace(/【[^】]*】|［[^］]*］|\[[^\]]*\]|＼[^／]*／|＜[^＞]*＞|<[^>]*>/g, " ")
    .replace(/[★☆◆◇■□●○※!！]+/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 46);
}

/**
 * Three cover boxes: display price, review count, rating. When the big cover price already
 * equals the display price, that box shows another Rakuten-derived fact instead.
 */
export function buildCoverFacts(f, countText = "") {
  const unitLabel = f.pack ? `1${f.pack.unit === "セット" ? "セット" : f.pack.unit}あたり` : "";
  const extras = [
    f.unitPrice ? { label: unitLabel, value: `約${yen(f.unitPrice)}` } : null,
    { label: "送料", value: f.freeShipping ? "無料" : "別途" },
    { label: "ポイント", value: `${f.rate}倍` },
  ].filter(Boolean);
  const facts = [
    f.hasDiscount ? { label: "表示価格", value: yen(f.price) } : extras.shift(),
    countText ? { label: "レビュー", value: countText } : extras.shift(),
    f.rating ? { label: "評価", value: `★${f.rating}` } : extras.shift(),
  ];
  return facts.filter(Boolean);
}

const DEFAULT_FIT_CHECKS = [
  "重い・かさばる日用品を玄関で受け取りたい人",
  "店頭とネットを実質価格で比べて買いたい人",
  "レビューの多い定番から選びたい人",
];

/**
 * Page 2 specs from Rakuten fields only: name, pack count, capacity, shipping, reviews.
 * Prices and the cover headline stay on the other pages.
 */
function buildProductSlide(item, f) {
  const capacity = parseCapacity(item.itemName, item.itemCaption);
  const countText = f.reviewCount > 0 ? `${f.reviewCount.toLocaleString("ja-JP")}件` : "";
  const rows = [];
  if (f.pack) rows.push({ key: "pack", label: "入り数", value: `${f.pack.count}${f.pack.unit}` });
  if (capacity) rows.push({ key: "capacity", label: "容量", value: capacity.label });
  rows.push({ key: "shipping", label: "送料", value: f.freeShipping ? "無料" : "別途" });
  if (countText) rows.push({ key: "reviews", label: "レビュー", value: countText });
  if (f.rating) rows.push({ key: "rating", label: "評価", value: `★${f.rating}` });

  let burstKey = "";
  let burst = null;
  for (const key of ["pack", "capacity", "reviews", "rating", "shipping"]) {
    const row = rows.find((r) => r.key === key);
    if (!row) continue;
    if (key === "shipping" && row.value !== "無料") continue;
    burstKey = key;
    burst = key === "shipping" ? { top: "", main: "送料無料" } : { top: row.label, main: row.value };
    break;
  }

  const shop = String(item.shopName || "").replace(/\s+/g, " ").trim();
  return {
    type: "product",
    kicker: shop ? shop.slice(0, 14) : "商品の中身",
    name: cleanProductName(item.itemName),
    burst,
    facts: rows
      .filter((r) => r.key !== burstKey)
      .slice(0, 3)
      .map(({ label, value }) => ({ label, value })),
  };
}

/**
 * Build the five affiliate pages: cover, product specs, price, reviews & fit, CTA.
 */
export function buildAffiliateSlides({ parsed = {}, item = {}, eventInfo = {}, now = new Date() } = {}) {
  const f = buildItemFacts(item);
  const priceText = yen(f.hasDiscount ? f.effective : f.price);
  const amount = priceText.replace(/円$/, "");
  const prefix = f.hasDiscount ? "実質" : "";
  const ctx = { item, eventInfo, now };

  const coverIn = parsed.cover || {};
  let lead = cleanText(coverIn.lead || "", 12).replace(/\n/g, "");
  if (!lead || findUnsupportedNumbers(lead, ctx).length > 0) lead = "今回の注目品が";
  const kicker = cleanText(coverIn.kicker || "楽天でまとめ買いするなら", 14).replace(/\d+/g, "");

  const countText = f.reviewCount > 0 ? `${f.reviewCount.toLocaleString("ja-JP")}件` : "";
  const coverFacts = buildCoverFacts(f, countText);
  const shippingInFacts = coverFacts.some((fact) => fact.label === "送料");
  const burst =
    f.rate >= 2
      ? { top: "ポイント", main: `${f.rate}倍` }
      : f.freeShipping && !shippingInFacts
        ? { top: "", main: "送料無料" }
        : null;

  const checks = (Array.isArray(parsed.fit_checks) ? parsed.fit_checks : [])
    .map((c) => cleanText(c, 24))
    .filter((c) => c && !/[0-9０-９]/.test(c))
    .slice(0, 3);

  const rows = [{ label: "表示価格", value: yen(f.price), highlight: !f.hasDiscount }];
  if (f.hasDiscount) {
    rows.push({ label: `ポイント還元（${f.rate}倍）`, value: `−${yen(f.points)}相当` });
    rows.push({ label: "実質価格", value: yen(f.effective), highlight: true });
  } else {
    rows.push({ label: "ポイント", value: `${f.rate}倍` });
    if (f.rating && countText) rows.push({ label: "レビュー", value: `★${f.rating}（${countText}）` });
  }
  if (f.unitPrice) rows.push({ label: `1${f.pack.unit === "セット" ? "セット" : f.pack.unit}あたり（${f.pack.count}${f.pack.unit}）`, value: `約${yen(f.unitPrice)}` });
  rows.push({ label: "送料", value: f.freeShipping ? "無料" : "別途確認" });

  return [
    {
      type: "cover",
      kicker,
      hook: `${lead}\n${prefix}${priceText}`,
      marker: `${prefix}${priceText}`,
      burst,
      facts: coverFacts,
    },
    buildProductSlide(item, f),
    {
      type: "price",
      title: "価格とお得さ",
      tagText: f.hasDiscount ? "ポイント込みの実質価格" : "表示価格",
      prefix,
      effective: { amount },
      lead: f.hasDiscount ? `表示価格から${yen(f.points)}分がポイントで戻る計算` : "",
      rows,
      note: "ポイントは楽天の付与条件に沿って後日付与されます。倍率・上限・価格は投稿時点の情報です。",
    },
    {
      type: "review",
      rating: f.rating,
      count: countText,
      checks: checks.length > 0 ? checks : DEFAULT_FIT_CHECKS,
      precheck: [f.pack ? "入数・容量" : "容量・サイズ", "送料条件", "ポイント上限"],
    },
    {
      type: "cta",
      kicker: "最後に",
      headline: "商品ページは\n返信欄から見られます",
      marker: "返信欄",
      prefix,
      effective: { amount },
      lines: [
        f.hasDiscount ? `表示${yen(f.price)}・ポイント${f.rate}倍` : "",
        [f.rating ? `★${f.rating}` : "", countText ? `（${countText}）` : "", f.freeShipping ? "・送料無料" : ""].join(""),
      ].filter(Boolean),
      bubble: "保存して比較にも使えます",
      note: "価格・ポイント倍率は投稿時点の情報です",
    },
  ];
}

/**
 * Carousel slides are built only for affiliate posts; engagement and value posts are text-only.
 */
export function buildCarouselSlides({ slot, parsed = {}, item = null, eventInfo = {}, now = new Date() } = {}) {
  if (slot === "affiliate" && item) return buildAffiliateSlides({ parsed, item, eventInfo, now });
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
      max_completion_tokens: 1600,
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
    const slides = buildCarouselSlides({ slot, parsed, item, eventInfo, now });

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
    if (slot === "affiliate" && item) {
      const unsupported = findUnsupportedNumbers(`${parentText}\n${replyText}`, { item, eventInfo, now });
      if (unsupported.length > 0) {
        validation.ok = false;
        validation.errors.push(
          `商品データにない数字（${unsupported.join(", ")}）を使わないでください。価格・倍率・件数・評価・商品名の数量だけを使う`
        );
      }
    }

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
