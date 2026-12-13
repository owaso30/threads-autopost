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
      `スロット: 朝の会話投稿（engagement）。テーマ: ${theme}`,
      "要件（競合で伸びている文章投稿は70〜150字。Threadsは1投稿1テーマでリプライと会話を促す。画像は付けない）:",
      "- parentText: 改行込みで70〜150文字。69文字以下は不合格。スマホ1画面で読める長さ。",
      "- 必ず空行（連続する改行）を1つ以上入れる。1つの長い段落だけの投稿は不合格。",
      "- 【最重要】AI感・教科書的・一般論・説教調を完全に排除する。「高すぎると見送りがち、安すぎると買い直しが増える」「今日からは〜しよう」「〜が大切です」「〜決めないで」「失敗しないコツは〜」のような解説AI的・上から目線の言い回しは禁止。",
      "- 暮らしや買い物の中で、誰でも経験があるのに言語化できていなかった『小さな心理・矛盾・本音・もったいなさ』を突き、『そう言われたらそうだよね』と共感できる内容にする。",
      "- 【口調】基本は丁寧な「です・ます」調にする（〜ですよね、〜たりします、〜ませんか、〜ですか？、〜でしょうか？、〜どちらですか？）。1行目のフックのみ体言止め可。タメ口（〜だよね、〜してる？、〜どう？、〜どっち？、〜どれ？、〜ちょうどいい？、〜しないで、〜見よう、〜しよう）は絶対に使わない。",
      "- 1行目は20字以内の共感フック（体言止め、または「〜ですよね」「〜ませんか」の丁寧な語りかけ）。1行目に「？」は付けない。末尾の問いかけと内容を重ねない。",
      "- 2行目以降は1行15〜25字前後で改行し、段落の間に空行を1つ入れる。全体は3〜5行＋空行。改行なしの長文ベタ打ちは禁止。1行は60字未満。",
      "- 未所持の商品を使った・届いたという体験は書かない。",
      "- 質問（「？」または「?」）は投稿の末尾に1回だけ。1行目と末尾で質問を重複させない。",
      "- 2択のときだけ「どちら」を使う（タメ口の「どっち」は禁止）。3つ以上の選択肢を「、」や「・」で並べたときは「どれ」を使う（「どちら」「どっち」は絶対に使わない）。",
      "- URLやPR表記は一切入れない。",
      "- 合格例（この感覚的な共感・ですます口調・空行・末尾1問の型を守る。内容はテーマに合わせて変える）:",
      "安いからと買った日用品ほど、",
      "なぜか棚の奥で余りがちですよね。",
      "",
      "結局いちばんコスパが良いのは、",
      "毎日迷わず手に取れる定番品だったりします。",
      "",
      "みなさんが『安さより定番に戻した』日用品は何ですか？",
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
      "- parentText: 90〜170文字。1行15〜25字前後で改行し、段落の間は空行を1つ入れる。箇条書きの記号は使わない。",
      "- 【最重要】AI感・教科書的・一般論・説教調を完全に排除する。「今日からは〜しよう」「〜が大切です」「〜決めないで」「失敗しないコツは〜」のような上から目線の言い回しは禁止。",
      "- 買い物やレビュー・ポイント計算で誰もが感じるリアルな気づきや本音（「そう言われたらそうだよね」と思える視点）を軸に、具体例や判断基準を1つだけ分かりやすく書く。",
      "- 【口調】基本は丁寧な「です・ます」調にする（〜ですよね、〜たりします、〜です、〜ますか？、〜でしょうか？、〜どちらですか？）。1行目のフックのみ体言止め可。タメ口（〜だよね、〜してる？、〜どう？、〜どっち？、〜どれ？、〜思い込んでない？、〜しないで、〜しよう）は絶対に使わない。",
      "- 1行目は20字以内の共感フック（体言止め、または「〜ですよね」「〜ませんか」の丁寧な語りかけ）。1行目に「？」は付けない。",
      "- 疑問符（「？」または「?」）は末尾の1回だけ。最後の1行は読者が一言で返信できる丁寧な問いかけ（〜ですか？／〜ますか？／〜どちらですか？）で終える。",
      "- 自分や家族が買った・使ったという体験談は書かない。URLやPR表記は一切入れない。",
      "- 数字は楽天の公式ルールとして広く知られたものか、計算例であることが分かる書き方だけにする。",
      "- 合格例:",
      "★4.5の高評価でも、星1〜2のレビューを",
      "開くと急に買う気が冷める瞬間ってありますよね。",
      "",
      "『梱包が雑』くらいならまだしも、",
      "『写真と別物』『2回で壊れた』が並ぶときは要注意です。",
      "",
      "みなさんは星の数と低評価の中身、",
      "どちらを先に見ていますか？",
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
    "要件（Threadsで伸びている商品紹介の型に合わせる。画像カードに商品名・価格・送料・レビュー件数・評価は載るので、親投稿はカタログ読み上げにしない。本文は短く止め、詳細とリンクは返信に置く）:",
    "- parentText: 100〜220文字。1行15〜25字前後で改行し、段落の間に空行を1つ入れる。構成は①20字以内の刺さるフック → ②どんな悩みや手間を解決できるか（商品の客観仕様・強みを生活者目線で1〜2文）→ ③いちばん効く数字を1〜2点だけ（例: 実質価格やレビュー件数など代表値）→ ④返信に商品ページを置いている旨の案内。URL・ハッシュタグ・PR表記はコード側で付けるので書かない。",
    "- 1行目のフックは名詞止めを避ける。誰のどんな悩み・シーン・お得感かが伝わる文にする（例: 冬の外出で耳まで冷える人へ / 重たい洗剤、玄関まで届く）。【PR】やPRで始めない。",
    "- 画像カードと数字を丸かぶりさせない。表示価格・実質価格・送料・レビュー件数・評価を全部並べて読まない。効く数字は1〜2点に絞る。",
    "- replyPitch: 60〜160文字。友達や詳しい生活者が一言添えるような自然な話し言葉で、どんな人に合うかと買う前に確認したい点（サイズ感・容量・送料条件など）を書く。「〜したい人向け。〜を兼ねたい場合に候補。〜を確認したいです。」のような硬い要約調は禁止。URLや注意書きは書かない。",
    "- cover: { kicker: 誰向け・どの場面か（12字以内）, lead: 表紙1行目。商品ジャンルを短く言い、2行目の価格（「実質◯円」または「◯円」）につながる形（10字以内・末尾は「が」「で」など。例: 大容量の洗剤が） }。2行目の価格はコード側で入れるので書かない。",
    "- deal_badge: なぜお得なのかを一言で強調するポップ帯テキスト（10〜16字以内。例: ポイント還元でお得 / まとめ買い高コスパ / 送料無料で試しやすい）。商品データと矛盾しない内容にし、数字は商品データ由来のみ。",
    "- merits: 買うメリット・想定されるメリット・なぜお得なのかの強調コピーを2点（各14〜22字程度。例: 重い詰め替えを玄関まで届けてもらえる / ポイント還元で1個あたりお得）。数字を使う場合は商品データ由来のみ、未所持品の虚偽体験表現禁止。",
    "- fit_checks: こんな方におすすめ・誰向けかのターゲット訴求を2〜3点（各14〜20字以内・数字を使わない・客観的な用途や場面で書く）。",
    "- 数字は上の商品データにあるものだけを使う（価格・倍率・件数・評価・商品名に含まれる数量）。",
    "- 未所持品のため「使ってみた」「届いた」等の虚偽体験表現は厳禁。",
    '- JSON出力形式: { "parentText": "...", "replyPitch": "...", "topicTag": "...", "cover": { "kicker": "...", "lead": "..." }, "deal_badge": "...", "merits": ["...", "..."], "fit_checks": ["...", "...", "..."] }',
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

const PROMO_NOISE_PHRASES = [
  /ゆうパケット対象/g,
  /ゆうパケット/g,
  /メール便/g,
  /ネコポス/g,
  /宅配便/g,
  /ポスト投函/g,
  /送料無料/g,
  /送料込/g,
  /ポイント\s*\d+\s*倍/g,
  /P\s*\d+\s*倍/gi,
  /\d[\d,]*\s*円\s*ポッキリ/g,
  /スーパー\s*DEAL/gi,
  /お買い物マラソン/g,
  /スーパー\s*SALE/gi,
  /タイムセール/g,
  /メディア紹介/g,
  /紹介商品/g,
  /あさイチ[^\s]*/g,
  /テレビ[^\s]*/g,
  /クーポン[^\s]*/g,
  /楽天\s*\d+\s*位/g,
];

const NOISE_TOKEN_REGEX =
  /^(?:ゆうパケット|メール便|ネコポス|宅配便|即納|あす楽|翌日配送|半額|DEAL|買い回り|限定|特価|NHK|TV|公式|正規|正規品|対象|人気|おすすめ)$/i;

/**
 * A short product label made of whole tokens from the item name.
 * Preserves text inside brackets, strips promo/shipping/media noise, and avoids cutting tokens mid-word.
 */
export function shortProductLabel(itemName = "", maxChars = 14) {
  let cleaned = String(itemName)
    .replace(/[【】［］\[\]＼／＜＞<>「」『』()（）|｜・/]+/g, " ")
    .replace(/[★☆◆◇■□●○※!！]+/g, " ");
  for (const pattern of PROMO_NOISE_PHRASES) {
    cleaned = cleaned.replace(pattern, " ");
  }
  const tokens = cleaned
    .replace(/\s+/g, " ")
    .trim()
    .split(" ")
    .map((tok) => tok.replace(/^[\s・,，.。:：;；\-‐—~～]+|[\s・,，.。:：;；\-‐—~～]+$/g, ""))
    .filter((tok) => tok && !NOISE_TOKEN_REGEX.test(tok));

  const kept = [];
  let len = 0;
  for (const tok of tokens) {
    const tokLen = [...tok].length;
    const add = (kept.length > 0 ? 1 : 0) + tokLen;
    if (kept.length > 0 && len + add > maxChars) break;
    if (kept.length === 0 && tokLen > maxChars) {
      kept.push([...tok].slice(0, maxChars).join(""));
      break;
    }
    kept.push(tok);
    len += add;
  }
  return kept.join(" ");
}

/**
 * Facts for the single affiliate card. The hero price and the point burst are separate,
 * so this list does not repeat them. Unit price appears only when a pack count is parsed.
 */
export function buildCoverFacts(f, countText = "") {
  const facts = [];
  if (f.hasDiscount) facts.push({ label: "表示価格", value: yen(f.price) });
  facts.push({ label: "送料", value: f.freeShipping ? "無料" : "別途" });
  if (countText) facts.push({ label: "レビュー", value: countText });
  if (f.rating) facts.push({ label: "評価", value: `★${f.rating}` });
  if (f.pack && f.unitPrice) {
    const unit = f.pack.unit === "セット" ? "セット" : f.pack.unit;
    facts.push({ label: `1${unit}あたり`, value: `約${yen(f.unitPrice)}` });
  }
  return facts;
}

/**
 * One affiliate card: short name, price, point rate, shipping, and reviews from item data.
 */
export function buildAffiliateSlides({ parsed = {}, item = {}, eventInfo = {}, now = new Date() } = {}) {
  const f = buildItemFacts(item);
  const priceText = yen(f.hasDiscount ? f.effective : f.price);
  const prefix = f.hasDiscount ? "実質" : "";
  const ctx = { item, eventInfo, now };

  const coverIn = parsed.cover || {};
  let lead = cleanText(coverIn.lead || "", 12).replace(/\n/g, "");
  if (!lead || findUnsupportedNumbers(lead, ctx).length > 0) lead = "";
  const kicker = cleanText(coverIn.kicker || "楽天でまとめ買いするなら", 14).replace(/\d+/g, "");
  const fromName = shortProductLabel(item.itemName);
  const leadBase = lead.replace(/[がでをに]$/u, "").trim();
  const leadIsQuantityOnly = /^[\d.,]+\s*[個本袋枚ロールパック箱缶足組セット円倍]+$/.test(leadBase);
  const name =
    fromName && ([...fromName].length > 4 || !leadBase || leadIsQuantityOnly)
      ? fromName
      : leadBase || fromName;

  const countText = f.reviewCount > 0 ? `${f.reviewCount.toLocaleString("ja-JP")}件` : "";
  const burst = f.rate >= 2 ? { top: "ポイント", main: `${f.rate}倍` } : null;

  const rawBadge = cleanText(parsed.deal_badge || parsed.why_deal || "", 18).replace(/\n/g, "");
  const fallbackBadge = f.hasDiscount
    ? `ポイント${f.rate}倍でお得`
    : f.pack && f.unitPrice
      ? "まとめ買い高コスパ"
      : f.freeShipping
        ? "送料無料で試しやすい"
        : f.reviewCount >= 100
          ? "高評価レビュー多数"
          : "毎日使える定番品";
  const dealBadge = rawBadge && findUnsupportedNumbers(rawBadge, ctx).length === 0 ? rawBadge : fallbackBadge;

  const rawMerits = Array.isArray(parsed.merits) ? parsed.merits : [];
  const safeMerits = rawMerits
    .map((m) => cleanText(m, 26).replace(/\n/g, ""))
    .filter((m) => m && findUnsupportedNumbers(m, ctx).length === 0)
    .slice(0, 2);
  if (safeMerits.length < 2) {
    if (f.hasDiscount && !safeMerits.some((m) => m.includes("実質"))) {
      safeMerits.push(`ポイント${f.rate}倍で実質${yen(f.effective)}`);
    }
    if (safeMerits.length < 2 && f.pack && f.unitPrice && !safeMerits.some((m) => m.includes("あたり"))) {
      safeMerits.push(`1${f.pack.unit}あたり約${yen(f.unitPrice)}で高コスパ`);
    }
    if (safeMerits.length < 2 && f.freeShipping && !safeMerits.some((m) => m.includes("送料無料"))) {
      safeMerits.push("送料無料で自宅まで届く手軽さ");
    }
    if (safeMerits.length < 2 && f.reviewCount >= 50 && !safeMerits.some((m) => m.includes("レビュー"))) {
      safeMerits.push(`レビュー${countText}の実績で選びやすい`);
    }
    if (safeMerits.length === 0) {
      safeMerits.push("毎日の暮らしで使いやすい定番品");
    }
  }

  const rawFits = Array.isArray(parsed.fit_checks) ? parsed.fit_checks : [];
  const safeFits = rawFits
    .map((c) => cleanText(c, 22).replace(/\n/g, ""))
    .filter((c) => c && findUnsupportedNumbers(c, ctx).length === 0)
    .slice(0, 3);
  if (safeFits.length === 0) {
    safeFits.push("日々のストックを切らしたくない方", "まとめ買いで手間を減らしたい方");
  }

  return [
    {
      type: "cover",
      kicker,
      name,
      hook: `${prefix}${priceText}`,
      marker: `${prefix}${priceText}`,
      burst,
      dealBadge,
      facts: buildCoverFacts(f, countText),
      merits: safeMerits.slice(0, 2),
      fitChecks: safeFits,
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

  const maxAttempts = slot === "engagement" ? 5 : 3;
  for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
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
      const cardTexts = [
        ...(Array.isArray(parsed.merits) ? parsed.merits : []),
        ...(Array.isArray(parsed.fit_checks) ? parsed.fit_checks : []),
        parsed.deal_badge || "",
        parsed.why_deal || "",
      ].join("\n");
      const unsupported = findUnsupportedNumbers(`${parentText}\n${replyText}\n${cardTexts}`, { item, eventInfo, now });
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

  throw new Error(`ガードレール検証に${maxAttempts}回失敗しました (${slot}): ${lastErrors.join(" / ")}`);
}
