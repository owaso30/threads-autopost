import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { loadNicheConfig } from "../src/core/config.js";
import {
  isValidRakutenAffiliateUrl,
  normalizeRakutenItem,
  searchRakutenItems,
} from "../src/clients/rakuten.js";
import {
  extractDealSignals,
  filterEligibleItems,
  scoreRakutenItem,
  selectBestRakutenItem,
} from "../src/content/scoring.js";

describe("rakuten & scoring", async () => {
  const nicheConfig = await loadNicheConfig();
  const now = new Date("2026-12-12T18:00:00+09:00");

  it("validates Rakuten affiliate URLs and normalizes items", () => {
    assert.equal(isValidRakutenAffiliateUrl("https://hb.afl.rakuten.co.jp/hgc/abc/"), true);
    assert.equal(isValidRakutenAffiliateUrl("https://a.r10.to/hN1234"), true);
    assert.equal(isValidRakutenAffiliateUrl("https://item.rakuten.co.jp/shop/item/"), false);
    assert.equal(isValidRakutenAffiliateUrl("https://www.amazon.co.jp/dp/B000"), false);

    const normalized = normalizeRakutenItem({
      itemCode: "shop:1001",
      itemName: "【スーパーDEAL】炭酸水 24本   送料無料",
      itemPrice: 2000,
      pointRate: 20,
      affiliateRate: 4,
      reviewAverage: 4.7,
      reviewCount: 1200,
      postageFlag: 0,
      shopName: "公式ストア",
      affiliateUrl: "https://hb.afl.rakuten.co.jp/hgc/123/",
      mediumImageUrls: [{ imageUrl: "http://thumbnail.image.rakuten.co.jp/test.jpg?_ex=128x128" }],
    });
    assert.equal(normalized.effectivePrice, 1600);
    assert.equal(normalized.isFreeShipping, true);
    assert.equal(normalized.imageUrl, "https://thumbnail.image.rakuten.co.jp/test.jpg?_ex=800x800");

    const invalidAff = normalizeRakutenItem({
      itemName: "通常URLのみ商品",
      itemPrice: 1500,
      affiliateUrl: "https://item.rakuten.co.jp/shop/item/",
    });
    assert.equal(invalidAff.affiliateUrl, null);
  });

  it("retries once on HTTP 429 during searchRakutenItems", async () => {
    let calls = 0;
    const mockFetch = async (url) => {
      calls += 1;
      assert.match(url, /openapi\.rakuten\.co\.jp/);
      if (calls === 1) {
        return { ok: false, status: 429, json: async () => ({ error: "rate_limit" }) };
      }
      return {
        ok: true,
        status: 200,
        json: async () => ({
          Items: [
            {
              itemCode: "s:1",
              itemName: "テスト商品",
              itemPrice: 1980,
              affiliateUrl: "https://a.r10.to/test",
            },
          ],
        }),
      };
    };

    const items = await searchRakutenItems({
      keyword: "洗剤",
      applicationId: "app123",
      accessKey: "key123",
      fetchFn: mockFetch,
      sleepFn: async () => {},
    });
    assert.equal(calls, 2);
    assert.equal(items.length, 1);
    assert.equal(items[0].itemCode, "s:1");
  });

  it("applies hard cutoffs in filterEligibleItems", () => {
    const base = {
      itemCode: "ok:1",
      itemName: "高評価洗剤",
      itemPrice: 2980,
      pointRate: 1,
      reviewAverage: 4.5,
      reviewCount: 200,
      shopName: "Aショップ",
      affiliateUrl: "https://hb.afl.rakuten.co.jp/hgc/ok1/",
    };

    const candidates = [
      base,
      { ...base, itemCode: "badurl", affiliateUrl: null },
      { ...base, itemCode: "lowrev", reviewCount: 20 },
      { ...base, itemCode: "highprice", itemPrice: 8000 },
      { ...base, itemCode: "dupitem" },
      { ...base, itemCode: "dupshop", shopName: "直近ショップ" },
    ];

    const recentPosts = [
      {
        slot: "affiliate",
        itemCode: "dupitem",
        shopName: "直近ショップ",
        postedAt: "2026-12-10T20:00:00+09:00",
        affiliateUrl: "https://a.r10.to/old",
      },
    ];

    const { eligible, rejected } = filterEligibleItems(candidates, {
      eventInfo: { isEventDay: false },
      recentPosts,
      now,
    });
    assert.equal(eligible.length, 1);
    assert.equal(eligible[0].itemCode, "ok:1");
    assert.equal(rejected.length, 5);
  });

  it("scores items transparently and selects best item", async () => {
    const signals = extractDealSignals({
      itemName: "【半額クーポン】スーパーDEAL 大容量セット 1000円ポッキリ",
      itemCaption: "まとめ買い",
    });
    assert.equal(signals.hasHalfOff, true);
    assert.equal(signals.hasCoupon, true);
    assert.equal(signals.hasSuperDeal, true);
    assert.equal(signals.has1000Pokkiri, true);
    assert.equal(signals.hasBulk, true);

    const highItem = {
      itemCode: "best:1",
      itemName: "【スーパーDEAL】防寒 電気毛布 節電 半額",
      itemPrice: 3280,
      pointRate: 20,
      affiliateRate: 5,
      reviewAverage: 4.8,
      reviewCount: 1500,
      postageFlag: 0,
      isFreeShipping: true,
      shopName: "優良ショップ",
      affiliateUrl: "https://hb.afl.rakuten.co.jp/hgc/best1/",
    };

    const scored = scoreRakutenItem(highItem, {
      eventInfo: { isEventDay: true, monthSeasonKeywords: ["防寒", "節電"] },
      category: { id: "seasonal-saving", months: [12, 1] },
      now,
    });
    assert.ok(scored.score >= 70);
    assert.equal(scored.breakdown.priceBand, 20);
    assert.equal(scored.breakdown.dealValue, 30);

    const selected = await selectBestRakutenItem({
      nicheConfig,
      eventInfo: { isEventDay: true, monthSeasonKeywords: ["防寒", "節電"] },
      ownPosts: [],
      now,
      searchFn: async () => [highItem],
      sleepFn: async () => {},
      randomFn: () => 0,
    });
    assert.equal(selected.item.itemCode, "best:1");
    assert.equal(selected.candidateCount, 1);
  });
});
