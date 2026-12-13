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

  it("rejects engagement drafts that pair a 3-item list with どっち or どちら", () => {
    const withCommas = validatePostDraft({
      slot: "engagement",
      parentText:
        "家計で削れた実感\n\n固定費、食費、日用品費。\n我慢が続くかは別の話で\n続きやすさも気になる。\n\n手応えがあったのはどっち？",
      topicTag: "節約",
      now: satNow,
      nicheConfig,
    });
    assert.equal(withCommas.ok, false);
    assert.ok(withCommas.errors.some((e) => e.includes("どっち")));

    const withDots = validatePostDraft({
      slot: "engagement",
      parentText:
        "買い方で迷う日\n\nまとめ買い・こまめ買い・都度買い。\n在庫の置き場所も悩むし\n補充のタイミングもズレる。\n\n続いてるのはどちら？",
      topicTag: "節約",
      now: satNow,
      nicheConfig,
    });
    assert.equal(withDots.ok, false);
    assert.ok(withDots.errors.some((e) => e.includes("どちら")));

    const trailingBinary = validatePostDraft({
      slot: "engagement",
      parentText: "固定費、食費、日用品費、どっち？",
      topicTag: "節約",
      now: satNow,
      nicheConfig,
    });
    assert.equal(trailingBinary.ok, false);
    assert.ok(trailingBinary.errors.some((e) => e.includes("どっち")));
  });

  it("rejects engagement drafts with two or more question marks", () => {
    const res = validatePostDraft({
      slot: "engagement",
      parentText:
        "今年いちばん削れたのはどれ？\n\n固定費と食費で迷ってる。\n日用品費も見ないと\n全体像がつかめない。\n\nどっちが効いた？",
      topicTag: "節約",
      now: satNow,
      nicheConfig,
    });
    assert.equal(res.ok, false);
    assert.ok(res.errors.some((e) => e.includes("疑問符")));
  });

  it("rejects a long unwrapped engagement paragraph and a post that does not end with a question", () => {
    const longLine = `${"見直しが止まりがち。".repeat(6)}どれ？`;
    assert.ok(longLine.length >= 60);
    const longRes = validatePostDraft({
      slot: "engagement",
      parentText: longLine,
      topicTag: "節約",
      now: satNow,
      nicheConfig,
    });
    assert.equal(longRes.ok, false);
    assert.ok(longRes.errors.some((e) => e.includes("60字以上")));

    const notClosed = validatePostDraft({
      slot: "engagement",
      parentText:
        "食費の見直し、どこから手を付けた？\n\n我慢が続かないのが悩みで\n日用品費も気になるけど\n順序が決まらない。",
      topicTag: "節約",
      now: satNow,
      nicheConfig,
    });
    assert.equal(notClosed.ok, false);
    assert.ok(notClosed.errors.some((e) => e.includes("末尾")));
  });

  it("rejects engagement drafts under 70 characters or without a blank line", () => {
    const tooShort = validatePostDraft({
      slot: "engagement",
      parentText: "節約どこから\n\nまとめ買い派、こまめ買い派、どっち？",
      topicTag: "節約",
      now: satNow,
      nicheConfig,
    });
    assert.equal(tooShort.ok, false);
    assert.ok(tooShort.errors.some((e) => e.includes("70文字以上")));

    const noBlank = validatePostDraft({
      slot: "engagement",
      parentText:
        "節約って結局どこから効く\n食費は我慢が続かないし\n日用品は置き場にも困る。\n固定費は手続きが面倒で\n後回しにしがち。\nまとめ買い派、こまめ買い派、どっち？",
      topicTag: "節約",
      now: satNow,
      nicheConfig,
    });
    assert.equal(noBlank.ok, false);
    assert.ok(noBlank.errors.some((e) => e.includes("空行")));
  });

  it("accepts a 2-choice, a 3-choice, and an open engagement question", () => {
    const twoChoice = validatePostDraft({
      slot: "engagement",
      parentText:
        "節約って結局どこから効く\n\n食費は我慢が続かないし\n日用品は置き場にも困る。\n固定費は手続きが面倒で\n後回しにしがち。\n\nまとめ買い派、こまめ買い派、どっち？",
      topicTag: "節約",
      now: satNow,
      nicheConfig,
    });
    assert.equal(twoChoice.ok, true, twoChoice.errors.join(" / "));
    assert.ok(twoChoice.ok && twoChoice.errors.length === 0);
    assert.ok(
      "節約って結局どこから効く\n\n食費は我慢が続かないし\n日用品は置き場にも困る。\n固定費は手続きが面倒で\n後回しにしがち。\n\nまとめ買い派、こまめ買い派、どっち？"
        .length >= 70
    );

    const threeChoice = validatePostDraft({
      slot: "engagement",
      parentText:
        "家計で削れた実感、どこにある\n\n固定費、食費、日用品費。\n我慢が続くかは別の話で\n続きやすさも気になる。\n\nいちばん手応えがあったのはどれ？",
      topicTag: "節約",
      now: satNow,
      nicheConfig,
    });
    assert.equal(threeChoice.ok, true, threeChoice.errors.join(" / "));

    const openQuestion = validatePostDraft({
      slot: "engagement",
      parentText:
        "買い回り、毎回迷わない\n\n店舗数を増やすと\nつい余計なものまで入る。\n上限ポイントの手前で\n止まるのがいちばん難しい。\n\n最近の失敗談、何がある？",
      topicTag: "節約",
      now: satNow,
      nicheConfig,
    });
    assert.equal(openQuestion.ok, true, openQuestion.errors.join(" / "));
  });
});
