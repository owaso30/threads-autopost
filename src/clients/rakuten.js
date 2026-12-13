/**
 * @fileoverview 楽天市場商品検索 API（v2026 / v2022）クライアントおよび正規化・アフィリエイト URL 検証モジュール。
 *
 * 責務:
 * - 楽天市場 API への検索リクエスト送信（`accessKey` 有無による新旧エンドポイント自動切替、HTTP 429 リトライ）
 * - API レスポンスの v2 スコアリング・生成用スキーマへの正規化
 * - 正規楽天アフィリエイト URL（`hb.afl.rakuten.co.jp` / `a.r10.to`）の厳格な検証
 *
 * 注意点:
 * - 2026 年以降の楽天 API 新仕様（`openapi.rakuten.co.jp/.../20260401`）では `accessKey` と登録済み `Referer`/`Origin` が必須。
 * - 非楽天リンクやアフィリエイト未発行の通常商品 URL は `affiliateUrl: null` とし、後段のフィルタで必ず除外する。
 * - `imageUrl` は API レスポンス正規化項目として保持するが、v2 本番カード生成（`src/content/cards.js`）では文字完結デザインのため商品画像は埋め込まない。
 */

import { RAKUTEN_REFERER } from "../core/config.js";

const LEGACY_ENDPOINT =
  "https://app.rakuten.co.jp/services/api/IchibaItem/Search/20220601";
const NEW_ENDPOINT =
  "https://openapi.rakuten.co.jp/ichibams/api/IchibaItem/Search/20260401";

/** 正規の楽天アフィリエイト短縮・リダイレクトドメインのみ許可（通常商品URLや外部ECを遮断） */
const RAKUTEN_AFFILIATE_URL_REGEX = /^https?:\/\/(hb\.afl\.rakuten\.co\.jp|a\.r10\.to)\//i;

const defaultSleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function resolveCredentials(overrides = {}) {
  return {
    applicationId: overrides.applicationId ?? process.env.RAKUTEN_APPLICATION_ID ?? "",
    affiliateId: overrides.affiliateId ?? process.env.RAKUTEN_AFFILIATE_ID ?? "",
    accessKey: overrides.accessKey ?? process.env.RAKUTEN_ACCESS_KEY ?? "",
    referer: overrides.referer ?? RAKUTEN_REFERER,
  };
}

function buildHeaders(referer) {
  let origin = "https://growfolio-note.com";
  try {
    origin = new URL(referer).origin;
  } catch {
    // Referer が不正な場合は既定の Origin へフォールバック
  }
  return {
    "User-Agent":
      "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36",
    Referer: referer,
    Origin: origin,
    Accept: "application/json",
  };
}

/**
 * URL が正規の楽天アフィリエイト URL（`hb.afl.rakuten.co.jp` または `a.r10.to`）であるかを検証する。
 *
 * @param {string} url - 検証対象の URL
 * @returns {boolean} 正規楽天アフィリエイト URL なら `true`
 */
export function isValidRakutenAffiliateUrl(url) {
  return typeof url === "string" && RAKUTEN_AFFILIATE_URL_REGEX.test(url.trim());
}

function upgradeImageUrl(url) {
  if (!url || typeof url !== "string") return "";
  let normalized = url.trim().replace(/^http:\/\//i, "https://");
  if (!/^https:\/\//i.test(normalized)) return "";
  if (/[?&]_ex=/i.test(normalized)) {
    normalized = normalized.replace(/([?&]_ex=)\d+x\d+/i, "$1800x800");
  } else {
    normalized += (normalized.includes("?") ? "&" : "?") + "_ex=800x800";
  }
  return normalized;
}

function pickRawUrl(entry) {
  if (typeof entry === "string" && /^https?:\/\//i.test(entry)) return entry;
  if (entry && typeof entry === "object") {
    const nested = entry.imageUrl || entry.url;
    if (typeof nested === "string" && /^https?:\/\//i.test(nested)) return nested;
  }
  return "";
}

function extractImageUrl(item) {
  const candidates = [
    item.mediumImageUrls,
    item.smallImageUrls,
    item.mediumImageUrl,
    item.smallImageUrl,
    item.imageUrl,
  ];
  for (const entry of candidates) {
    const direct = pickRawUrl(entry);
    if (direct) return upgradeImageUrl(direct);
    if (Array.isArray(entry)) {
      for (const row of entry) {
        const u = pickRawUrl(row);
        if (u) return upgradeImageUrl(u);
      }
    }
  }
  return "";
}

/**
 * 楽天市場 API の生アイテムデータを v2 スコアリング・生成用スキーマへ正規化する。
 *
 * @param {Object} raw - API レスポンス要素（`formatVersion=2` またはネスト `Item` 形式）
 * @returns {Object|null} 正規化済み商品オブジェクト。必須項目（商品名・正の価格）欠落時は `null`
 */
export function normalizeRakutenItem(raw) {
  const item = raw?.Item || raw;
  if (!item || typeof item !== "object") return null;

  const itemName = String(item.itemName || item.name || "").replace(/\s+/g, " ").trim();
  const itemPrice = Number(item.itemPrice ?? item.price ?? 0);
  if (!itemName || !Number.isFinite(itemPrice) || itemPrice <= 0) return null;

  const pointRate = Math.max(1, Number(item.pointRate ?? 1) || 1);
  // 実質価格の過大評価を防ぐため、ポイント還元率は上限 50% に丸めて計算する
  const effectivePrice = Math.round(itemPrice * (1 - Math.min(pointRate, 50) / 100));
  // postageFlag: 0=送料無料 / 1=送料別（未設定時は安全側で 1=送料別 扱い）
  const postageFlag =
    item.postageFlag === undefined || item.postageFlag === null
      ? 1
      : Number(item.postageFlag);

  const rawAffUrl = typeof item.affiliateUrl === "string" ? item.affiliateUrl.trim() : "";

  return {
    itemCode: String(item.itemCode || "").trim(),
    itemName,
    itemPrice,
    pointRate,
    effectivePrice,
    affiliateRate: Number(item.affiliateRate ?? 0) || 0,
    reviewAverage: Number(item.reviewAverage ?? 0) || 0,
    reviewCount: Number(item.reviewCount ?? 0) || 0,
    postageFlag,
    isFreeShipping: postageFlag === 0,
    itemCaption: String(item.itemCaption || "").replace(/\s+/g, " ").trim(),
    shopName: String(item.shopName || "").trim(),
    genreId: String(item.genreId || "").trim(),
    affiliateUrl: isValidRakutenAffiliateUrl(rawAffUrl) ? rawAffUrl : null,
    imageUrl: extractImageUrl(item),
  };
}

/**
 * 楽天市場商品検索 API を呼び出し、正規化済み商品配列を返す。
 * `accessKey` が設定されている場合は v2026 新エンドポイント、未設定時は v2022 レガシーエンドポイントを使用する。
 *
 * @param {Object} [options={}] - 検索条件・DI オプション
 * @param {string} [options.keyword] - 検索キーワード
 * @param {number} [options.hits=30] - 取得件数
 * @param {string} [options.sort="-reviewCount"] - ソート順
 * @param {number} [options.minPrice] - 最低価格
 * @param {number} [options.maxPrice] - 最高価格
 * @param {number} [options.postageFlag] - 送料フラグ
 * @param {number} [options.pointRateFlag] - ポイント変倍フラグ
 * @param {number} [options.pointRate] - ポイント倍率
 * @param {typeof fetch} [options.fetchFn=fetch] - テスト用 fetch DI
 * @param {Function} [options.sleepFn] - テスト用 sleep DI
 * @returns {Promise<Array<Object>>} 正規化済み商品オブジェクト配列
 */
export async function searchRakutenItems(options = {}) {
  const {
    keyword,
    hits = 30,
    sort = "-reviewCount",
    minPrice,
    maxPrice,
    postageFlag,
    pointRateFlag,
    pointRate,
    fetchFn = fetch,
    sleepFn = defaultSleep,
  } = options;

  const { applicationId, affiliateId, accessKey, referer } = resolveCredentials(options);
  if (!applicationId || !keyword) return [];

  const endpoint = accessKey ? NEW_ENDPOINT : LEGACY_ENDPOINT;
  const params = new URLSearchParams({
    applicationId,
    keyword,
    hits: String(hits),
    sort,
    formatVersion: "2",
    imageFlag: "1",
  });

  if (affiliateId) params.set("affiliateId", affiliateId);
  if (accessKey) params.set("accessKey", accessKey);
  if (minPrice !== undefined) params.set("minPrice", String(minPrice));
  if (maxPrice !== undefined) params.set("maxPrice", String(maxPrice));
  if (postageFlag !== undefined) params.set("postageFlag", String(postageFlag));
  if (pointRateFlag !== undefined) params.set("pointRateFlag", String(pointRateFlag));
  if (pointRate !== undefined) params.set("pointRate", String(pointRate));

  const headers = buildHeaders(referer);
  const url = `${endpoint}?${params}`;

  let res = await fetchFn(url, { headers });
  // 楽天 API の秒間レート制限（HTTP 429）時は 1.5 秒待機して1回だけリトライする
  if (res.status === 429) {
    await sleepFn(1500);
    res = await fetchFn(url, { headers });
  }

  const data = await res.json();
  if (!res.ok) {
    const errMsg = data?.error_description || data?.error || `HTTP ${res.status}`;
    throw new Error(`楽天API検索失敗 (${res.status}): ${String(errMsg).slice(0, 200)}`);
  }

  const rawItems = Array.isArray(data?.Items) ? data.Items : [];
  return rawItems.map(normalizeRakutenItem).filter(Boolean);
}
