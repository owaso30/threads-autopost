import { RAKUTEN_REFERER } from "./config.js";

const LEGACY_ENDPOINT =
  "https://app.rakuten.co.jp/services/api/IchibaItem/Search/20220601";
const NEW_ENDPOINT =
  "https://openapi.rakuten.co.jp/ichibams/api/IchibaItem/Search/20260401";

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
    // Fallback to default origin if referer is malformed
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
 * Validate that a URL is a genuine Rakuten affiliate link.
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
 * Normalize a raw Rakuten Ichiba API item into v2 scoring/generation schema.
 */
export function normalizeRakutenItem(raw) {
  const item = raw?.Item || raw;
  if (!item || typeof item !== "object") return null;

  const itemName = String(item.itemName || item.name || "").replace(/\s+/g, " ").trim();
  const itemPrice = Number(item.itemPrice ?? item.price ?? 0);
  if (!itemName || !Number.isFinite(itemPrice) || itemPrice <= 0) return null;

  const pointRate = Math.max(1, Number(item.pointRate ?? 1) || 1);
  const effectivePrice = Math.round(itemPrice * (1 - Math.min(pointRate, 50) / 100));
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
 * Search Rakuten Ichiba items using v2026 (with accessKey) or legacy v2022 endpoint.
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
