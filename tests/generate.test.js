import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { loadNicheConfig } from "../src/config.js";
import {
  buildAffiliateReply,
  buildCarouselSlides,
  buildItemFactPoints,
  finalizeAffiliateParent,
  generatePostDraft,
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
        parentText: "お買い物マラソンで損しないための買い回り目安を整理。1店舗あたり1,000円以上で倍率が上がり、上限7,000ポイントから逆算すると合計購入額の最適ラインが見えます。",
        topicTag: "お得情報",
        slides: [{ title: "上限早見表", badge: "保存版", bullets: ["1,000円以上", "最大10倍"], highlight: "上限7,000pt" }],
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
    assert.deepEqual(val.slides.map((s) => s.type), ["cover", "point", "cta"]);
    assert.equal(val.slides[0].hook, "上限早見表");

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

  it("builds affiliate carousel as one-message cover, data pages, angle page and CTA", async () => {
    const client = createMockOpenAI([
      {
        parentText: "炭酸水のケース買い、1本あたりで見てますか？\n24本で表示2,980円、実質2,709円。\n商品ページは返信に載せています。",
        replyPitch: "ケースで玄関まで届けてほしい人向け。置き場所は先に確認を。",
        topicTag: "楽天購入品",
        cover: { kicker: "炭酸水をケース買いするなら", hook: "【保存版】24本で\n実質2,709円", marker: "実質2,709円" },
        angle_point: { heading: "こんな人に向いています", note: "重いケースを玄関で受け取りたい人。" },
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
    assert.deepEqual(draft.slides.map((s) => s.type), ["cover", "point", "point", "point", "cta"]);
    const [cover, price, review] = draft.slides;
    assert.equal(cover.hook, "24本で\n実質2,709円");
    assert.equal(cover.marker, "実質2,709円");
    assert.equal(price.figure, "実質2,709円");
    assert.match(price.note, /表示2,980円・ポイント10倍/);
    assert.match(price.note, /送料無料/);
    assert.equal(review.figure, "★4.6");
    assert.match(review.note, /850件/);
    assert.match(client.calls[0].messages[1].content, /送料: 送料無料/);
  });

  it("finalizes affiliate parent and reply PR disclosure placement", () => {
    assert.equal(finalizeAffiliateParent("【PR】洗剤が実質656円"), "洗剤が実質656円\n\n#PR");
    assert.equal(finalizeAffiliateParent("#PR 洗剤が実質656円 #PR"), "洗剤が実質656円\n\n#PR");
    assert.equal(finalizeAffiliateParent("PREMIUM洗剤が実質656円"), "PREMIUM洗剤が実質656円\n\n#PR");
    const reply = buildAffiliateReply("向いている人の説明 #お得", "https://a.r10.to/abc");
    assert.equal(reply, "向いている人の説明\n\nPR｜楽天市場の商品ページ\nhttps://a.r10.to/abc\n※価格・ポイント倍率は投稿時点の情報です");
  });

  it("derives fact pages only from item data", () => {
    const points = buildItemFactPoints({ itemPrice: 1000, effectivePrice: 1000, pointRate: 1, postageFlag: 1, reviewCount: 0 });
    assert.equal(points.length, 1);
    assert.equal(points[0].figure, "1,000円");
    assert.match(points[0].note, /送料は別途確認/);
    assert.deepEqual(buildCarouselSlides({ slot: "value", parsed: {} }), []);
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
