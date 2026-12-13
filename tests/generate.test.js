import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { loadNicheConfig } from "../src/core/config.js";
import {
  buildAffiliateReply,
  buildAffiliateSlides,
  buildCarouselSlides,
  buildItemFacts,
  finalizeAffiliateParent,
  findUnsupportedNumbers,
  generatePostDraft,
  parsePackQuantity,
  QUESTION_TONE_RATIO,
  selectAffiliateAngle,
  selectClosingTone,
  shortProductLabel,
} from "../src/content/generate.js";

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
        parentText:
          "スーパーDEALの日用品まとめ買い\n\n洗剤と柔軟剤で迷いますが\n置き場も考えると悩ましいですよね。\n補充のタイミングもズレやすいです。\n\nどちらを先にストックしていますか？ #お得",
        topicTag: "節約",
      },
    ]);
    const eng = await generatePostDraft({
      slot: "engagement",
      nicheConfig,
      eventInfo,
      now,
      openaiClient: engClient,
      closingTone: "question",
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
        parentText:
          "お買い物マラソンで『あと1店舗』を埋めようとして、\nつい不要なお菓子までカゴに入れてしまいませんか。\n\nポイントのために払う金額のほうが高くなると分かっていても、\n10店舗の数字を見ると迷いますよね。\n\n買い回りって何店舗くらいで止めていますか？",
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
      closingTone: "question",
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

  it("builds a single affiliate card with price, points, shipping, and reviews", async () => {
    const client = createMockOpenAI([
      {
        parentText:
          "重い炭酸水、玄関まで届く\n\nラベルレス24本なら\n分別の手間も減らせる。\n実質2,709円が目安。\n\n商品ページは返信に載せています。",
        replyPitch:
          "ケースで玄関まで届けてほしい人に合いやすいです。置き場の広さと、1日どのくらい飲むかはページで確認してみてください。",
        topicTag: "楽天購入品",
        cover: { kicker: "炭酸水をケース買いするなら", lead: "【保存版】24本が" },
        deal_badge: "ポイント10倍でお得",
        merits: ["ポイント10倍で実質2,709円・1本約113円", "ラベルレスで分別の手間を省ける"],
        fit_checks: ["重いケースを玄関で受け取りたい方", "ラベルをはがす手間を省きたい方", "毎日炭酸水を飲む方"],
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
    assert.deepEqual(draft.slides.map((s) => s.type), ["cover"]);
    const [cover] = draft.slides;
    assert.equal(cover.name, "ラベルレス炭酸水 24本");
    assert.equal(cover.hook, "実質2,709円");
    assert.equal(cover.marker, "実質2,709円");
    assert.deepEqual(cover.burst, { top: "ポイント", main: "10倍" });
    assert.equal(cover.dealBadge, "ポイント10倍でお得");
    assert.deepEqual(cover.merits, ["ポイント10倍で実質2,709円・1本約113円", "ラベルレスで分別の手間を省ける"]);
    assert.deepEqual(cover.fitChecks, ["重いケースを玄関で受け取りたい方", "ラベルをはがす手間を省きたい方", "毎日炭酸水を飲む方"]);
    assert.deepEqual(
      cover.facts.map((f) => [f.label, f.value]),
      [
        ["表示価格", "2,980円"],
        ["送料", "無料"],
        ["レビュー", "850件"],
        ["評価", "★4.6"],
        ["1本あたり", "約113円"],
      ]
    );
    assert.match(client.calls[0].messages[1].content, /送料: 送料無料/);
    assert.match(draft.parentText, /\n\n#PR$/);
    assert.match(draft.replyText, /PR｜楽天市場の商品ページ/);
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
    assert.equal(plain.length, 1);
    assert.equal(plain[0].name, "タオル");
    assert.equal(plain[0].hook, "1,000円");
    assert.equal(plain[0].burst, null);
    assert.deepEqual(plain[0].facts.map((f) => [f.label, f.value]), [
      ["送料", "別途"],
    ]);
    assert.ok(!plain[0].facts.some((f) => f.label === "ポイント" || f.label === "1個あたり" || f.label === "表示価格"));

    const onePercent = buildAffiliateSlides({ item: { itemName: "帽子", itemPrice: 1887, effectivePrice: 1868, pointRate: 1, postageFlag: 0, reviewAverage: 4.48, reviewCount: 3465 } });
    assert.equal(onePercent[0].hook, "1,887円");
    assert.equal(onePercent[0].burst, null);
    assert.deepEqual(
      onePercent[0].facts.map((f) => [f.label, f.value]),
      [
        ["送料", "無料"],
        ["レビュー", "3,465件"],
        ["評価", "★4.48"],
      ]
    );
    assert.ok(!onePercent[0].facts.some((f) => f.label === "ポイント"));
    const packed = buildAffiliateSlides({ item: { itemName: "洗剤 4個セット", itemPrice: 2000, pointRate: 1, postageFlag: 0, reviewAverage: 4.5, reviewCount: 120 } });
    assert.equal(packed[0].name, "洗剤 4個セット");
    assert.deepEqual(packed[0].facts.find((f) => f.label === "1個あたり"), { label: "1個あたり", value: "約500円" });
    assert.equal(packed[0].burst, null);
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
    assert.equal(sized.length, 1);
    assert.equal(sized[0].name, "柔軟剤 1080ml×4個");
    assert.deepEqual(sized[0].facts.find((f) => f.label === "1個あたり"), { label: "1個あたり", value: "約500円" });
    assert.equal(buildItemFacts({ itemName: "漬物 180g×2袋", itemPrice: 1080, effectivePrice: 1069, pointRate: 1 }).unitPrice, 540);
    assert.equal(
      shortProductLabel("＼ポイント5倍／ フレーバー ナッツ 詰め合わせ nuts link 送料無料 2026 おつまみ セット ギフト"),
      "フレーバー ナッツ"
    );
    const peelerLabel = shortProductLabel(
      "【ののじ キャベピィMAX(ダークグリーン)】・ ゆうパケット対象・ NHK 「あさイチ」紹介商品 ・ ピーラー キャベツ 千切り スライサー"
    );
    assert.ok(peelerLabel.includes("ののじ"), peelerLabel);
    assert.ok(peelerLabel.includes("キャベピィMAX"), peelerLabel);
    assert.ok(!peelerLabel.includes("ゆうパケット"), peelerLabel);

    const leadFallback = buildAffiliateSlides({
      parsed: { cover: { kicker: "時短調理に", lead: "ののじのキャベツピーラーが" } },
      item: { itemName: "【公式】・ゆうパケット対象・送料無料", itemPrice: 1540, pointRate: 1, postageFlag: 0 },
    });
    assert.equal(leadFallback[0].name, "ののじのキャベツピーラー");
    assert.deepEqual(buildCarouselSlides({ slot: "value", parsed: {} }), []);
    assert.deepEqual(buildCarouselSlides({ slot: "affiliate", parsed: {} }), []);
  });

  it("parses pack quantities and flags unsupported numbers", () => {
    assert.deepEqual(parsePackQuantity("トイレットペーパー 12ロール入り"), { count: 12, unit: "ロール" });
    assert.deepEqual(parsePackQuantity("炭酸水 500ml×24本"), { count: 24, unit: "本" });
    assert.deepEqual(parsePackQuantity("洗剤 ３個セット"), { count: 3, unit: "個" });
    assert.equal(parsePackQuantity("洗剤 詰め替え 1080ml"), null);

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

  it("asks engagement posts for one closing question and polite empathetic tone", async () => {
    const prompts = [];
    const client = {
      chat: {
        completions: {
          create: async ({ messages }) => {
            prompts.push(messages[1].content);
            return {
              choices: [
                {
                  message: {
                    content: JSON.stringify({
                      parentText:
                        "安いからと買った日用品ほど、\nなぜか棚の奥で余りがちですよね。\n\n結局いちばんコスパが良いのは、\n毎日迷わず手に取れる定番品だったりします。\n\nみなさんが『安さより定番に戻した』日用品は何ですか？",
                      topicTag: "節約",
                    }),
                  },
                },
              ],
            };
          },
        },
      },
    };
    await generatePostDraft({
      slot: "engagement",
      nicheConfig,
      eventInfo,
      now,
      openaiClient: client,
      closingTone: "question",
    });
    assert.match(prompts[0], /（engagement \/ 問いかけモード）/);
    assert.match(prompts[0], /70〜150文字/);
    assert.match(prompts[0], /69文字以下は不合格/);
    assert.match(prompts[0], /空行（連続する改行）を1つ以上/);
    assert.match(prompts[0], /合格例/);
    assert.match(prompts[0], /20字以内/);
    assert.match(prompts[0], /末尾に1回だけ/);
    assert.match(prompts[0], /3つ以上/);
    assert.match(prompts[0], /です・ます/);
    assert.doesNotMatch(prompts[0], /points|cover/);
  });

  it("asks value posts for polite empathetic text with hook line and closing question", async () => {
    const prompts = [];
    const client = {
      chat: {
        completions: {
          create: async ({ messages }) => {
            prompts.push(messages[1].content);
            return {
              choices: [
                {
                  message: {
                    content: JSON.stringify({
                      parentText:
                        "★4.5の高評価でも、星1〜2のレビューを\n開くと急に買う気が冷める瞬間ってありますよね。\n\n『梱包が雑』くらいならまだしも、\n『写真と別物』『2回で壊れた』が並ぶときは要注意です。\n\nみなさんは星の数と低評価の中身、どちらを先に見ていますか？",
                      topicTag: "お得情報",
                    }),
                  },
                },
              ],
            };
          },
        },
      },
    };
    await generatePostDraft({
      slot: "value",
      nicheConfig,
      eventInfo,
      now,
      openaiClient: client,
      closingTone: "question",
    });
    assert.match(prompts[0], /90〜170文字/);
    assert.match(prompts[0], /1行目は20字以内の共感フック/);
    assert.match(prompts[0], /です・ます/);
    assert.match(prompts[0], /丁寧な問いかけ/);
    assert.doesNotMatch(prompts[0], /points|cover/);
  });

  it("retries automatically with guardrail feedback when validation fails", async () => {
    const retryClient = createMockOpenAI([
      {
        parentText: "実際に使ってみたら最高でした。",
        topicTag: "暮らし",
      },
      {
        parentText:
          "日用品のストック管理\n\n切らす前に補充する派と\n底が見えてから買う派で分かれますよね。\n置き場の余裕も関係してきます。\n\nみなさんは切らす前に買いますか？",
        topicTag: "暮らし",
      },
    ]);

    const draft = await generatePostDraft({
      slot: "engagement",
      nicheConfig,
      eventInfo,
      now,
      openaiClient: retryClient,
      closingTone: "question",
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

  it("samples closingTone at ~25% question and ~75% statement", () => {
    assert.equal(QUESTION_TONE_RATIO, 0.25);
    assert.equal(selectClosingTone(0), "question");
    assert.equal(selectClosingTone(0.249), "question");
    assert.equal(selectClosingTone(0.25), "statement");
    assert.equal(selectClosingTone(0.99), "statement");

    const samples = 10000;
    let questionCount = 0;
    for (let i = 0; i < samples; i += 1) {
      if (selectClosingTone(i / samples) === "question") questionCount += 1;
    }
    assert.equal(questionCount, 2500);
  });

  it("enforces statement mode (non-question) for engagement and value slots", async () => {
    const engClient = createMockOpenAI([
      {
        parentText:
          "安いからと買った日用品ほど、\nなぜか棚の奥で余りがちですよね。\n\n結局いちばんコスパが良いのは定番品です。\n\nみなさんはどうですか？",
        topicTag: "節約",
      },
      {
        parentText:
          "安いからと買った日用品ほど、\nなぜか棚の奥で余りがちですよね。\n\n結局いちばんコスパが良いのは、\n毎日迷わず手に取れる定番品だったりします。\n\n少し高くても、使い切れるもののほうが満足度は高いです。",
        topicTag: "節約",
      },
    ]);
    const eng = await generatePostDraft({
      slot: "engagement",
      nicheConfig,
      eventInfo,
      now,
      openaiClient: engClient,
      randomFn: () => 0.5,
    });
    assert.equal(eng.closingTone, "statement");
    assert.equal(eng.attempts, 2);
    assert.match(engClient.calls[0].messages[1].content, /非問いかけモード/);
    assert.match(engClient.calls[0].messages[1].content, /問いかけ禁止/);
    assert.doesNotMatch(eng.parentText, /[？?]/);

    const valClient = createMockOpenAI([
      {
        parentText:
          "★4.5の高評価でも、星1〜2のレビューを\n開くと急に買う気が冷める瞬間ってありますよね。\n\n『梱包が雑』くらいならまだしも、\n『写真と別物』『2回で壊れた』が並ぶときは要注意です。\n\n星の数だけでなく低評価の理由まで見ておくと安心です。",
        topicTag: "お得情報",
      },
    ]);
    const val = await generatePostDraft({
      slot: "value",
      nicheConfig,
      eventInfo,
      now,
      openaiClient: valClient,
      randomFn: () => 0.8,
    });
    assert.equal(val.closingTone, "statement");
    assert.equal(val.attempts, 1);
    assert.match(valClient.calls[0].messages[1].content, /非問いかけモード/);
    assert.doesNotMatch(val.parentText, /[？?]/);
  });
});
