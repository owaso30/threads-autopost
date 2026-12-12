import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { loadNicheConfig } from "../src/config.js";
import { sanitizeHashtags, validatePostDraft } from "../src/guardrails.js";

describe("guardrails", async () => {
  const nicheConfig = await loadNicheConfig();
  // 2026-12-12 is Saturday (土) in JST; tomorrow is Sunday (日)
  const satNow = new Date("2026-12-12T12:00:00+09:00");

  it("sanitizes hashtags except #PR", () => {
    const cleaned = sanitizeHashtags("お買い物マラソン開催中 #お得情報 #楽天 #PR #節約術");
    assert.equal(cleaned, "お買い物マラソン開催中 #PR");
  });

  it("rejects banned and fabricated experience phrases", () => {
    const res = validatePostDraft({
      slot: "engagement",
      parentText: "実際に使ってみたら家の空気変わる洗剤、どっち派ですか？",
      topicTag: "暮らし",
      now: satNow,
      nicheConfig,
    });
    assert.equal(res.ok, false);
    assert.ok(res.errors.some((e) => e.includes("禁止フレーズ")));
    assert.ok(res.errors.some((e) => e.includes("虚偽体験フレーズ")));
  });

  it("detects weekday contradiction", () => {
    const res1 = validatePostDraft({
      slot: "engagement",
      parentText: "金曜に買うと得する日用品、何を選びますか？",
      topicTag: "お得情報",
      now: satNow,
      nicheConfig,
    });
    assert.equal(res1.ok, false);
    assert.ok(res1.errors.some((e) => e.includes("曜日矛盾")));

    const res2 = validatePostDraft({
      slot: "engagement",
      parentText: "今日、日曜に買うべき日用品はどれですか？",
      topicTag: "お得情報",
      now: satNow,
      nicheConfig,
    });
    assert.equal(res2.ok, false);
    assert.ok(res2.errors.some((e) => e.includes("曜日矛盾")));
  });

  it("rejects prefix duplicates and high 2-gram similarity", () => {
    const recent = [
      { parentText: "お買い物マラソンで日用品をまとめ買いするとき、何店舗まで走りますか？" },
    ];
    const res = validatePostDraft({
      slot: "engagement",
      parentText: "お買い物マラソンで日用品をまとめ買いするとき、洗剤は買いますか？",
      topicTag: "節約",
      now: satNow,
      recentPosts: recent,
      nicheConfig,
    });
    assert.equal(res.ok, false);
    assert.ok(res.errors.some((e) => e.includes("先頭15文字") || e.includes("類似度")));
  });

  it("enforces affiliate parent/reply rules and topicTag constraint", () => {
    const badAff = validatePostDraft({
      slot: "affiliate",
      parentText: "洗剤がお得です https://hb.afl.rakuten.co.jp/hgc/xxx",
      replyText: "こちらからどうぞ",
      topicTag: "関係ないタグ",
      now: satNow,
      nicheConfig,
    });
    assert.equal(badAff.ok, false);
    assert.ok(badAff.errors.some((e) => e.includes("URLを直貼り")));
    assert.ok(badAff.errors.some((e) => e.includes("広告表示（#PR）")));
    assert.ok(badAff.errors.some((e) => e.includes("リプライに広告表示（PR）")));
    assert.ok(badAff.errors.some((e) => e.includes("具体的な数字")));
    assert.ok(badAff.errors.some((e) => e.includes("正規楽天アフィリエイトURL")));
    assert.ok(badAff.errors.some((e) => e.includes("topicTag")));

    const leadingPr = validatePostDraft({
      slot: "affiliate",
      parentText: "【PR】表示価格3,980円がスーパーDEAL30%還元で実質2,786円相当。",
      replyText: "PR｜楽天市場の商品ページ\nhttps://hb.afl.rakuten.co.jp/hgc/test123/",
      topicTag: "お得情報",
      now: satNow,
      nicheConfig,
    });
    assert.equal(leadingPr.ok, false);
    assert.ok(leadingPr.errors.some((e) => e.includes("冒頭に【PR】")));

    const goodAff = validatePostDraft({
      slot: "affiliate",
      parentText: "表示価格3,980円がスーパーDEAL30%還元で実質2,786円相当。\nレビュー1,200件超の日用品セット。\n\n#PR",
      replyText: "まとめ買いの単価を下げたい方向け。\n\nPR｜楽天市場の商品ページ\nhttps://hb.afl.rakuten.co.jp/hgc/test123/",
      topicTag: "お得情報",
      now: satNow,
      nicheConfig,
    });
    assert.equal(goodAff.ok, true, goodAff.errors.join(" / "));
  });

  it("requires question mark and forbids URL/PR in engagement slot", () => {
    const noQuestion = validatePostDraft({
      slot: "engagement",
      parentText: "【PR】ドラッグストアと楽天の価格比較まとめ https://example.com",
      topicTag: "節約",
      now: satNow,
      nicheConfig,
    });
    assert.equal(noQuestion.ok, false);
    assert.ok(noQuestion.errors.some((e) => e.includes("URLを含めることは禁止")));
    assert.ok(noQuestion.errors.some((e) => e.includes("PR表記を含めることは禁止")));
    assert.ok(noQuestion.errors.some((e) => e.includes("問いかけ")));
  });
});
