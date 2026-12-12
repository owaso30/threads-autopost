import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { loadNicheConfig } from "../src/config.js";
import {
  buildAffiliateReply,
  buildAffiliateSlides,
  buildCarouselSlides,
  buildItemFacts,
  finalizeAffiliateParent,
  findUnsupportedNumbers,
  generatePostDraft,
  parseCapacity,
  parsePackQuantity,
  selectAffiliateAngle,
} from "../src/generate.js";

function createMockOpenAI(responses) {
  let index = 0;
  const calls = [];
  return {
    calls,
    chat: {
      completions: {
        create: async (params) => {
          calls.push(params);
          const content = responses[Math.min(index, responses.length - 1)];
          index += 1;
          return {
            choices: [{ message: { content: JSON.stringify(content) } }],
          };
        },
      },
    },
  };
}

describe("generatePostDraft", async () => {
  const nicheConfig = await loadNicheConfig();
  const now = new Date("2026-12-12T12:00:00+09:00");
  const eventInfo = {
    eventSummary: "通常日（イベント外）",
    monthSeasonKeywords: ["防寒", "乾燥対策"],
  };

  it("generates engagement, value, and affiliate drafts with mock OpenAI", async () => {
    const engClient = createMockOpenAI([
      {
        parentText: "スーパーDEALの日用品まとめ買い、みなさんは洗剤と柔軟剤のどちらを先にストックしますか？ #お得",
        topicTag: "節約",
      },
    ]);
    const eng = await generatePostDraft({
      slot: "engagement",
      nicheConfig,
      eventInfo,
      now,
      openaiClient: engClient,
    });
    assert.equal(eng.slot, "engagement");
    assert.equal(eng.topicTag, "節約");
    assert.doesNotMatch(eng.parentText, /#お得/);

    const valClient = createMockOpenAI([
      {
        parentText: "お買い物マラソンで損しないための買い回り目安を整理。1店舗あたり1,000円以上で倍率が上がります。",
        topicTag: "お得情報",
      },
      {
        parentText: "買い回り、何店舗で止めてる？\n\n1店舗1,000円以上で倍率が上がるので\n上限ポイントから逆算すると\n無駄買いを減らせます。\n\nみんなは5店舗派？10店舗派？",
        topicTag: "お得情報",
        slides: [{ title: "上限早見表", bullets: ["1,000円以上"] }],
      },
    ]);
    const val = await generatePostDraft({
      slot: "value",
      nicheConfig,
      eventInfo,
      now,
      openaiClient: valClient,
    });
    assert.equal(val.slot, "value");
    assert.equal(val.attempts, 2);
    assert.match(val.parentText, /？$/);
    assert.deepEqual(val.slides, []);

    const affClient = createMockOpenAI([
      {
        parentText: "【PR】表示価格2,980円・ポイント10倍で実質2,709円相当。レビュー850件・星4.6の炭酸水24本セットは1本あたり約113円。",
        replyPitch: "ラベルレスで分別の手間を減らせる点も高評価が集まっています。",
        topicTag: "楽天購入品",
        slides: [{ title: "実質単価チェック", badge: "1本113円", bullets: ["24本入り", "送料無料"], highlight: "★4.6" }],
      },
    ]);
    const aff = await generatePostDraft({
      slot: "affiliate",
      nicheConfig,
      eventInfo,
      item: {
        itemName: "ラベルレス炭酸水 24本",
        itemPrice: 2980,
        effectivePrice: 2709,
        pointRate: 10,
        reviewAverage: 4.6,
        reviewCount: 850,
        postageFlag: 1,
        shopName: "公式ショップ",
        affiliateUrl: "https://hb.afl.rakuten.co.jp/hgc/mock123/",
      },
      now,
      openaiClient: affClient,
    });
    assert.equal(aff.slot, "affiliate");
    assert.equal(aff.angle, "deal_math");
    assert.doesNotMatch(aff.parentText, /^【PR】|^#PR|^PR/);
    assert.match(aff.parentText, /\n\n#PR$/);
    assert.equal(aff.parentText.match(/PR/g).length, 1);
    assert.match(aff.replyText, /PR｜楽天市場の商品ページ\nhttps:\/\/hb\.afl\.rakuten\.co\.jp/);
    assert.match(aff.replyText, /投稿時点の情報/);
    assert.doesNotMatch(aff.replyText, /⤵️/);
  });

  it("builds the 5-page affiliate LP: cover, product, price, review, CTA", async () => {
    const client = createMockOpenAI([
      {
        parentText: "炭酸水のケース買い、1本あたりで見てますか？\n24本で表示2,980円、実質2,709円。\n商品ページは返信に載せています。",
        replyPitch: "ケースで玄関まで届けてほしい人向け。置き場所は先に確認を。",
        topicTag: "楽天購入品",
        cover: { kicker: "炭酸水をケース買いするなら", lead: "【保存版】24本が" },
        fit_checks: ["重いケースを玄関で受け取りたい人", "ラベルをはがす手間を省きたい人", "1日3本飲む人"],
      },
    ]);
    const draft = await generatePostDraft({
      slot: "affiliate",
      nicheConfig,
      eventInfo,
      item: {
        itemName: "ラベルレス炭酸水 24本",
        itemPrice: 2980,
        effectivePrice: 2709,
        pointRate: 10,
        reviewAverage: 4.6,
        reviewCount: 850,
        postageFlag: 0,
        affiliateUrl: "https://hb.afl.rakuten.co.jp/hgc/mock123/",
      },
      now,
      openaiClient: client,
    });
    assert.deepEqual(draft.slides.map((s) => s.type), ["cover", "product", "price", "review", "cta"]);
    const [cover, product, price, review, cta] = draft.slides;
    assert.equal(cover.hook, "24本が\n実質2,709円");
    assert.equal(cover.marker, "実質2,709円");
    assert.deepEqual(cover.burst, { top: "ポイント", main: "10倍" });
    assert.deepEqual(
      cover.facts.map((f) => [f.label, f.value]),
      [
        ["表示価格", "2,980円"],
        ["レビュー", "850件"],
        ["評価", "★4.6"],
      ]
    );
    assert.equal(product.name, "ラベルレス炭酸水 24本");
    assert.equal(product.kicker, "商品の中身");
    assert.deepEqual(product.burst, { top: "入り数", main: "24本" });
    assert.deepEqual(product.facts, [
      { label: "送料", value: "無料" },
      { label: "レビュー", value: "850件" },
      { label: "評価", value: "★4.6" },
    ]);
    assert.equal(JSON.stringify(product).includes("円"), false);
    assert.equal(JSON.stringify(product).includes("2,709"), false);
    assert.equal(price.effective.amount, "2,709");
    assert.deepEqual(
      price.rows.map((r) => [r.label, r.value]),
      [
        ["表示価格", "2,980円"],
        ["ポイント還元（10倍）", "−271円相当"],
        ["実質価格", "2,709円"],
        ["1本あたり（24本）", "約113円"],
        ["送料", "無料"],
      ]
    );
    assert.equal(review.rating, "4.6");
    assert.equal(review.count, "850件");
    assert.deepEqual(review.checks, ["重いケースを玄関で受け取りたい人", "ラベルをはがす手間を省きたい人"]);
    assert.equal(cta.effective.amount, "2,709");
    assert.match(client.calls[0].messages[1].content, /送料: 送料無料/);
  });

  it("rejects affiliate drafts that invent numbers not in the item data", async () => {
    const client = createMockOpenAI([
      {
        parentText: "炭酸水が今だけ半額の1,490円。",
        replyPitch: "ケースで届けてほしい人向け。",
        topicTag: "楽天購入品",
      },
      {
        parentText: "炭酸水24本が表示2,980円、ポイント10倍で実質2,709円。",
        replyPitch: "ケースで届けてほしい人向け。",
        topicTag: "楽天購入品",
      },
    ]);
    const draft = await generatePostDraft({
      slot: "affiliate",
      nicheConfig,
      eventInfo,
      item: { itemName: "ラベルレス炭酸水 24本", itemPrice: 2980, effectivePrice: 2709, pointRate: 10, affiliateUrl: "https://a.r10.to/x" },
      now,
      openaiClient: client,
    });
    assert.equal(draft.attempts, 2);
    assert.match(client.calls[1].messages[1].content, /1490/);
  });

  it("finalizes affiliate parent and reply PR disclosure placement", () => {
    assert.equal(finalizeAffiliateParent("【PR】洗剤が実質656円"), "洗剤が実質656円\n\n#PR");
    assert.equal(finalizeAffiliateParent("#PR 洗剤が実質656円 #PR"), "洗剤が実質656円\n\n#PR");
    assert.equal(finalizeAffiliateParent("PREMIUM洗剤が実質656円"), "PREMIUM洗剤が実質656円\n\n#PR");
    const reply = buildAffiliateReply("向いている人の説明 #お得", "https://a.r10.to/abc");
    assert.equal(reply, "向いている人の説明\n\nPR｜楽天市場の商品ページ\nhttps://a.r10.to/abc\n※価格・ポイント倍率は投稿時点の情報です");
  });

  it("derives price facts only from item data", () => {
    const facts = buildItemFacts({ itemName: "洗剤 詰め替え 4個セット", itemPrice: 3280, effectivePrice: 2624, pointRate: 20, reviewAverage: 4.65, reviewCount: 1420, postageFlag: 0 });
    assert.deepEqual(
      { ...facts, pack: undefined },
      { price: 3280, effective: 2624, rate: 20, points: 656, pack: undefined, unitPrice: 656, reviewCount: 1420, rating: "4.65", freeShipping: true, hasDiscount: true }
    );
    assert.deepEqual(facts.pack, { count: 4, unit: "個" });

    const plain = buildAffiliateSlides({ item: { itemName: "タオル", itemPrice: 1000, pointRate: 1, postageFlag: 1 } });
    assert.equal(plain.length, 5);
    assert.equal(plain[0].hook, "今回の注目品が\n1,000円");
    assert.equal(plain[0].burst, null);
    assert.equal(plain[1].name, "タオル");
    assert.equal(plain[1].burst, null);
    assert.deepEqual(plain[1].facts, [{ label: "送料", value: "別途" }]);
    assert.equal(JSON.stringify(plain[1]).includes("円"), false);
    assert.deepEqual(plain[2].rows.map((r) => r.value), ["1,000円", "1倍", "別途確認"]);
    assert.equal(plain[2].prefix, "");

    const onePercent = buildAffiliateSlides({ item: { itemName: "帽子", itemPrice: 1887, effectivePrice: 1868, pointRate: 1, postageFlag: 0, reviewAverage: 4.48, reviewCount: 3465 } });
    assert.equal(onePercent[0].hook, "今回の注目品が\n1,887円");
    assert.equal(onePercent[0].burst, null);
    assert.deepEqual(
      onePercent[0].facts.map((f) => [f.label, f.value]),
      [
        ["送料", "無料"],
        ["レビュー", "3,465件"],
        ["評価", "★4.48"],
      ]
    );
    const packed = buildAffiliateSlides({ item: { itemName: "洗剤 4個セット", itemPrice: 2000, pointRate: 1, postageFlag: 0, reviewAverage: 4.5, reviewCount: 120 } });
    assert.deepEqual(packed[0].facts[0], { label: "1個あたり", value: "約500円" });
    assert.deepEqual(packed[1].burst, { top: "入り数", main: "4個" });
    assert.equal(JSON.stringify(packed[1]).includes("500"), false);
    assert.equal(JSON.stringify(packed[1]).includes("円"), false);
    const sized = buildAffiliateSlides({
      item: {
        itemName: "柔軟剤 1080ml×4個",
        itemCaption: "詰め替え",
        itemPrice: 2000,
        pointRate: 1,
        postageFlag: 1,
        reviewAverage: 4.2,
        reviewCount: 30,
        shopName: "楽天24",
      },
    });
    assert.equal(sized[1].kicker, "楽天24");
    assert.equal(sized[1].name, "柔軟剤 1080ml×4個");
    assert.deepEqual(sized[1].burst, { top: "入り数", main: "4個" });
    assert.deepEqual(sized[1].facts, [
      { label: "容量", value: "1080ml" },
      { label: "送料", value: "別途" },
      { label: "レビュー", value: "30件" },
    ]);
    assert.equal(JSON.stringify(sized[1]).includes("円"), false);
    assert.deepEqual(packed[0].burst, { top: "", main: "送料無料" });
    assert.ok(!plain[0].facts.some((f) => f.label === "表示価格"));
    assert.deepEqual(plain[0].facts.map((f) => f.label), ["送料", "ポイント"]);
    assert.deepEqual(onePercent[2].rows.map((r) => r.value), ["1,887円", "1倍", "★4.48（3,465件）", "無料"]);
    assert.equal(buildItemFacts({ itemName: "漬物 180g×2袋", itemPrice: 1080, effectivePrice: 1069, pointRate: 1 }).unitPrice, 540);
    assert.deepEqual(buildCarouselSlides({ slot: "value", parsed: {} }), []);
    assert.deepEqual(buildCarouselSlides({ slot: "affiliate", parsed: {} }), []);
  });

  it("parses pack quantities and flags unsupported numbers", () => {
    assert.deepEqual(parsePackQuantity("トイレットペーパー 12ロール入り"), { count: 12, unit: "ロール" });
    assert.deepEqual(parsePackQuantity("炭酸水 500ml×24本"), { count: 24, unit: "本" });
    assert.deepEqual(parsePackQuantity("洗剤 ３個セット"), { count: 3, unit: "個" });
    assert.equal(parsePackQuantity("洗剤 詰め替え 1080ml"), null);
    assert.deepEqual(parseCapacity("洗剤 詰め替え 1080ml"), { amount: "1080", unit: "ml", label: "1080ml" });
    assert.deepEqual(parseCapacity("炭酸水 500ml×24本"), { amount: "500", unit: "ml", label: "500ml" });
    assert.deepEqual(parseCapacity("水 ５００ｍｌ"), { amount: "500", unit: "ml", label: "500ml" });
    assert.deepEqual(parseCapacity("お茶 1.5L"), { amount: "1.5", unit: "L", label: "1.5L" });
    assert.deepEqual(parseCapacity("洗剤", "内容量 2kg"), { amount: "2", unit: "kg", label: "2kg" });
    assert.equal(parseCapacity("タオル"), null);

    const item = { itemName: "洗剤 4個セット 1080ml", itemPrice: 3280, effectivePrice: 2624, pointRate: 20, reviewAverage: 4.65, reviewCount: 1420 };
    const now = new Date("2026-12-12T12:00:00+09:00");
    assert.deepEqual(findUnsupportedNumbers("4個で3,280円、実質2,624円・1個656円・★4.65・1,420件・1080ml・12月12日", { item, now }), []);
    assert.deepEqual(findUnsupportedNumbers("今だけ50%オフで1,640円 https://a.r10.to/9999", { item, now }), ["50", "1640"]);
  });

  it("keeps value and engagement posts text-only (no carousel slides)", () => {
    const parsed = {
      cover: { kicker: "買う前に", hook: "表示価格で\n比べると損する" },
      points: [{ heading: "手順1", note: "説明1。" }],
    };
    assert.deepEqual(buildCarouselSlides({ slot: "value", parsed }), []);
    assert.deepEqual(buildCarouselSlides({ slot: "engagement", parsed }), []);
  });

  it("asks value posts for a short text with hook line and closing question", async () => {
    const prompts = [];
    const client = {
      chat: {
        completions: {
          create: async ({ messages }) => {
            prompts.push(messages[1].content);
            return { choices: [{ message: { content: JSON.stringify({ parentText: "送料込みで比べてる？\n\n例えば…\n\nみんなはどっち派？", topicTag: "お得情報" }) } }] };
          },
        },
      },
    };
    await generatePostDraft({ slot: "value", nicheConfig, eventInfo, now, openaiClient: client });
    assert.match(prompts[0], /90〜170文字/);
    assert.match(prompts[0], /1行目は.*20字以内のフック/);
    assert.match(prompts[0], /「？」で終える/);
    assert.doesNotMatch(prompts[0], /points|cover/);
  });

  it("retries automatically with guardrail feedback when validation fails", async () => {
    const retryClient = createMockOpenAI([
      {
        parentText: "実際に使ってみたら最高でした。",
        topicTag: "暮らし",
      },
      {
        parentText: "日用品のストック管理、切らす前に補充する派ですか？それとも底が見えてから買う派ですか？",
        topicTag: "暮らし",
      },
    ]);

    const draft = await generatePostDraft({
      slot: "engagement",
      nicheConfig,
      eventInfo,
      now,
      openaiClient: retryClient,
    });
    assert.equal(draft.attempts, 2);
    assert.equal(retryClient.calls.length, 2);
    const secondPrompt = retryClient.calls[1].messages[1].content;
    assert.match(secondPrompt, /前回の修正指示/);
  });

  it("rotates affiliate angles cleanly", () => {
    assert.equal(selectAffiliateAngle([]), "deal_math");
    assert.equal(selectAffiliateAngle([{ slot: "affiliate", angle: "deal_math" }]), "failure_avoid");
    assert.equal(selectAffiliateAngle([{ slot: "affiliate", angle: "qol_upgrade" }]), "deal_math");
  });
});
