/**
 * @fileoverview 楽天市場候補商品の決定論的ハードカットオフ・0〜100 スコアリング・最適商品選定モジュール。
 *
 * 責務:
 * - 商品名・説明文からのセールシグナル抽出（半額・クーポン・スーパーDEAL・1000円ポッキリ・まとめ買い）
 * - ハードカットオフ適用（正規アフィリURL・最低レビュー数50件/評価4.2以上・価格帯・14日商品重複・直近2投稿ショップ重複排除）
 * - 透明な 0〜100 点スコア算出（`priceBand:20` + `reviews:25` + `dealValue:30` + `commission:15` + `seasonEvent:10`）
 * - 優先カテゴリの自動ローテーションおよび上位プールからのランダム選定
 *
 * 注意点:
 * - AI の感覚任せではなく客観指標のみで商品を絞り込むことで、低評価品や非楽天リンク混入を構造的に防ぐ。
 */

import { isValidRakutenAffiliateUrl, searchRakutenItems } from "../clients/rakuten.js";
import { getJstParts, hoursBetween } from "../core/time.js";

const defaultSleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * 商品名と説明文からプロモーション・お得シグナルを抽出する。
 *
 * @param {Object} [item={}] - 正規化済み商品オブジェクト
 * @returns {{ hasHalfOff: boolean, hasCoupon: boolean, hasSuperDeal: boolean, has1000Pokkiri: boolean, hasBulk: boolean }}
 */
export function extractDealSignals(item = {}) {
  const text = `${item.itemName || ""} ${item.itemCaption || ""}`;
  return {
    hasHalfOff: /半額|50[%％]\s*OFF/i.test(text),
    hasCoupon: /クーポン|coupon/i.test(text),
    hasSuperDeal: /スーパー\s*DEAL|super\s*deal/i.test(text),
    has1000Pokkiri: /1,?000円ポッキリ/.test(text),
    hasBulk: /まとめ買い|大容量|セット|ケース/i.test(text),
  };
}

/**
 * 決定論的ハードカットオフを適用し、投稿候補として適格な商品のみを抽出する。
 *
 * カットオフ基準:
 * - 正規楽天アフィリエイト URL が存在すること
 * - レビュー件数 50 件以上かつ評価 4.2 以上（低品質商品の紹介防止）
 * - 価格が 1,000 円〜上限（通常日 5,500 円 / イベント日・ポイント10倍以上 15,000 円）以内
 * - 直近 14 日以内の既投稿 `itemCode` および直近 2 件の `shopName` と重複しないこと
 *
 * @param {Array<Object>} [items=[]] - 候補商品リスト
 * @param {Object} [options={}] - イベント情報・投稿履歴・現在日時
 * @returns {{ eligible: Array<Object>, rejected: Array<{ item: Object, reason: string }> }}
 */
export function filterEligibleItems(
  items = [],
  { eventInfo = {}, recentPosts = [], now = new Date() } = {}
) {
  const eligible = [];
  const rejected = [];

  const affiliatePosts = (recentPosts || [])
    .filter((p) => p?.slot === "affiliate" || Boolean(p?.affiliateUrl))
    .sort((a, b) => new Date(b.postedAt || 0) - new Date(a.postedAt || 0));

  const recentItemCodes = new Set(
    affiliatePosts
      .filter((p) => p?.itemCode && p?.postedAt && hoursBetween(p.postedAt, now) <= 14 * 24)
      .map((p) => p.itemCode)
  );
  const recentShops = new Set(
    affiliatePosts
      .slice(0, 2)
      .map((p) => p?.shopName)
      .filter(Boolean)
  );

  for (const item of items) {
    if (!item || !isValidRakutenAffiliateUrl(item.affiliateUrl)) {
      rejected.push({ item, reason: "invalid_affiliate_url" });
      continue;
    }
    if ((item.reviewCount || 0) < 50 || (item.reviewAverage || 0) < 4.2) {
      rejected.push({ item, reason: "low_reviews" });
      continue;
    }

    // セール日や高還元品はふるさと納税・家電等の高単価帯（最大15,000円）まで許容する
    const isSpecial = Boolean(
      eventInfo?.isEventDay || eventInfo?.isMajorSale || (item.pointRate || 1) >= 10
    );
    const maxPrice = isSpecial ? 15000 : 5500;
    if (item.itemPrice < 1000 || item.itemPrice > maxPrice) {
      rejected.push({ item, reason: "out_of_price_range" });
      continue;
    }

    if (item.itemCode && recentItemCodes.has(item.itemCode)) {
      rejected.push({ item, reason: "recent_item_code" });
      continue;
    }
    if (item.shopName && recentShops.has(item.shopName)) {
      rejected.push({ item, reason: "recent_shop_name" });
      continue;
    }

    eligible.push(item);
  }

  return { eligible, rejected };
}

/**
 * 適格商品を 0〜100 点の透明な基準でスコアリングする。
 *
 * 配点内訳（合計最大 100 点）:
 * - `priceBand` (最大20): Threads で反応が出やすい 1,000〜3,980 円帯を最優先
 * - `reviews` (最大25): 平均評価（最大15）＋ 対数レビュー件数（最大10）
 * - `dealValue` (最大30): ポイント倍率・半額・DEAL・クーポン・送料無料
 * - `commission` (最大15): アフィリエイト料率 × 1.5
 * - `seasonEvent` (最大10): 季節カテゴリ・季節キーワード・イベント適合度
 *
 * @param {Object} item - 正規化済み商品オブジェクト
 * @param {Object} [context={}] - イベント情報・カテゴリ定義・現在日時
 * @returns {{ score: number, breakdown: Object, signals: Object }}
 */
export function scoreRakutenItem(
  item,
  { eventInfo = {}, category = {}, now = new Date() } = {}
) {
  const signals = extractDealSignals(item);
  const price = item.itemPrice || 0;

  let priceBand = 0;
  if (price >= 1000 && price <= 3980) priceBand = 20;
  else if (price >= 3981 && price <= 5500) priceBand = 14;
  else if (price >= 5501 && price <= 15000) priceBand = 10;

  if ((eventInfo?.isMajorSale || eventInfo?.isEventDay) && price >= 1000 && price <= 1100) {
    priceBand = Math.min(20, priceBand + 3);
  }

  const avgScore = Math.min(15, Math.max(0, ((item.reviewAverage || 0) - 4.0) * 15));
  const countScore = Math.min(10, Math.log10(Math.max(1, item.reviewCount || 1)) * 3.2);
  const reviews = Number((avgScore + countScore).toFixed(2));

  const pr = item.pointRate || 1;
  let dealValue = pr >= 20 ? 15 : pr >= 10 ? 11 : pr >= 5 ? 6 : 1;
  if (signals.hasHalfOff) dealValue += 8;
  if (signals.hasSuperDeal) dealValue += 6;
  if (signals.hasCoupon) dealValue += 5;
  if (item.isFreeShipping || item.postageFlag === 0) dealValue += 5;
  dealValue = Math.min(30, dealValue);

  const commission = Math.min(15, Number(((item.affiliateRate || 0) * 1.5).toFixed(2)));

  const { month } = getJstParts(now);
  const seasonMonths = category?.seasonMonths || category?.months || [];
  let seasonEvent = 0;
  if (Array.isArray(seasonMonths) && seasonMonths.includes(month)) {
    seasonEvent += 5;
  }
  const itemText = `${item.itemName || ""} ${item.itemCaption || ""}`;
  const seasonKeywords = eventInfo?.monthSeasonKeywords || [];
  if (seasonKeywords.some((kw) => kw && itemText.includes(kw))) {
    seasonEvent += 3;
  }
  if (eventInfo?.isEventDay && (signals.hasBulk || signals.has1000Pokkiri || pr >= 5)) {
    seasonEvent += 2;
  }
  seasonEvent = Math.min(10, seasonEvent);

  const score = Number((priceBand + reviews + dealValue + commission + seasonEvent).toFixed(2));
  return {
    score,
    breakdown: { priceBand, reviews, dealValue, commission, seasonEvent },
    signals,
  };
}

function prioritizeCategories(categories = [], ownPosts = [], eventInfo = {}, now = new Date()) {
  const { month } = getJstParts(now);
  // 直近2回のアフィリ投稿と同一カテゴリの連続を避け、ジャンルの偏りを防ぐ
  const recentAffCats = new Set(
    (ownPosts || [])
      .filter((p) => p?.slot === "affiliate" && p?.categoryId)
      .slice(0, 2)
      .map((p) => p.categoryId)
  );

  const active = categories.filter((c) => {
    const months = c.seasonMonths || c.months;
    return !Array.isArray(months) || months.includes(month);
  });

  const nonRecent = active.filter((c) => !recentAffCats.has(c.id));
  const pool = nonRecent.length >= 2 ? nonRecent : active;

  return [...pool].sort((a, b) => {
    const aSeason = Array.isArray(a.seasonMonths || a.months) ? 1 : 0;
    const bSeason = Array.isArray(b.seasonMonths || b.months) ? 1 : 0;
    if (eventInfo?.isEventDay) {
      const aBoost = a.id === "pokkiri-1000" || a.id === "daily-deal" ? 2 : aSeason;
      const bBoost = b.id === "pokkiri-1000" || b.id === "daily-deal" ? 2 : bSeason;
      return bBoost - aBoost;
    }
    return bSeason - aSeason;
  });
}

/**
 * 優先度上位 2〜3 カテゴリを検索し、カットオフ・スコアリングを経て上位候補から 1 商品を選定する。
 *
 * @param {Object} [options={}] - ジャンル設定・イベント情報・投稿履歴・DI オプション
 * @returns {Promise<Object|null>} 選定結果（`item`, `category`, `score`, `breakdown`, `signals`, `candidateCount`）。適格品なし時は `null`
 */
export async function selectBestRakutenItem({
  nicheConfig = {},
  eventInfo = {},
  ownPosts = [],
  now = new Date(),
  searchFn = searchRakutenItems,
  sleepFn = defaultSleep,
  randomFn = Math.random,
} = {}) {
  const categories = Array.isArray(nicheConfig?.categories) ? nicheConfig.categories : [];
  if (categories.length === 0) return null;

  const targetCategories = prioritizeCategories(categories, ownPosts, eventInfo, now).slice(0, 3);
  const candidateMap = new Map();

  for (let i = 0; i < targetCategories.length; i += 1) {
    const category = targetCategories[i];
    const queries = Array.isArray(category.queries) ? category.queries : [];
    if (queries.length === 0) continue;

    const query = queries[Math.floor(randomFn() * queries.length)];
    // 楽天 API の 1 秒あたりリクエスト制限を回避するため検索間に 400ms 待機する
    if (i > 0) await sleepFn(400);

    const items = await searchFn({
      keyword: query,
      minPrice: category.priceRange?.min,
      maxPrice: category.priceRange?.max,
    });

    for (const item of items) {
      const key = item.itemCode || item.affiliateUrl || item.itemName;
      if (!candidateMap.has(key)) {
        candidateMap.set(key, { item, category });
      }
    }
  }

  const allItems = [...candidateMap.values()].map((entry) => entry.item);
  const { eligible } = filterEligibleItems(allItems, {
    eventInfo,
    recentPosts: ownPosts,
    now,
  });

  if (eligible.length === 0) return null;

  const scored = eligible
    .map((item) => {
      const key = item.itemCode || item.affiliateUrl || item.itemName;
      const category = candidateMap.get(key)?.category || {};
      const result = scoreRakutenItem(item, { eventInfo, category, now });
      return { item, category, ...result };
    })
    .sort((a, b) => b.score - a.score);

  // 毎回同一トップ商品ばかり選ばれないよう、最高点から 5 点差以内の最大 3 件からランダム選択する
  const topScore = scored[0].score;
  const topPool = scored.filter((s) => topScore - s.score <= 5).slice(0, 3);
  const chosen = topPool[Math.floor(randomFn() * topPool.length)];

  return {
    ...chosen,
    candidateCount: scored.length,
  };
}
