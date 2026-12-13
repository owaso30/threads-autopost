import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import {
  buildCardSvg,
  buildPublicCardUrls,
  escapeXml,
  estimateTextWidth,
  normalizeSlide,
  pruneOldCards,
  renderCarouselCards,
  splitEmphasisRuns,
  wrapJapaneseText,
} from "../src/cards.js";

describe("cards & resvg rendering", () => {
  it("escapes XML and wraps Japanese/ASCII text cleanly", () => {
    assert.equal(escapeXml(`<a & "b">`), "&lt;a &amp; &quot;b&quot;&gt;");
    const lines = wrapJapaneseText("お買い物マラソン2026年12月の攻略ポイントまとめ", 10);
    assert.ok(lines.length >= 2);
    assert.ok(lines.every((l) => l.length > 0));
  });

  it("keeps line-leading punctuation and numbers intact when wrapping", () => {
    const lines = wrapJapaneseText("表示価格3,280円からポイント20倍で計算します。", 12);
    assert.ok(lines.every((l) => !/^[。、円]/.test(l)), lines.join("|"));
    assert.ok(lines.some((l) => l.includes("3,280")), lines.join("|"));
  });

  it("splits numeric emphasis runs for red price typography", () => {
    const runs = splitEmphasisRuns("実質2,624円で★4.65");
    assert.deepEqual(
      runs.map((r) => [r.text, r.emphasis]),
      [
        ["実質", false],
        ["2,624円", true],
        ["で", false],
        ["★4.65", true],
      ]
    );
    assert.ok(estimateTextWidth("あい", 100) > estimateTextWidth("12", 100));
  });

  const affSlides = [
    {
      type: "cover",
      kicker: "洗剤をまとめ買いするなら",
      name: "高濃度洗剤",
      hook: "実質2,624円",
      marker: "実質2,624円",
      dealBadge: "ポイント20倍でお得",
      burst: { top: "ポイント", main: "20倍" },
      facts: [{ label: "表示価格", value: "3,280円" }, { label: "レビュー", value: "1,420件" }, { label: "送料", value: "無料" }],
      merits: ["ポイント20倍で実質2,624円", "大容量で補充の手間を軽減"],
      fitChecks: ["重たい洗剤を玄関で受け取りたい方", "買い回りの店舗数を増やしたい方"],
    },
    {
      type: "product",
      kicker: "楽天24",
      name: "高濃度 洗濯洗剤 4個セット",
      burst: { top: "入り数", main: "4個" },
      facts: [
        { label: "容量", value: "1080ml" },
        { label: "送料", value: "無料" },
        { label: "レビュー", value: "1,420件" },
      ],
    },
    {
      type: "price",
      prefix: "実質",
      effective: { amount: "2,624" },
      tagText: "ポイント込みの実質価格",
      rows: [{ label: "表示価格", value: "3,280円" }, { label: "実質価格", value: "2,624円", highlight: true }],
    },
    { type: "review", rating: "4.65", count: "1,420件", checks: ["重い洗剤を玄関で受け取りたい人"], precheck: ["入数・容量", "送料条件"] },
    { type: "cta", headline: "商品ページは\n返信欄から見られます", marker: "返信欄", prefix: "実質", effective: { amount: "2,624" }, lines: ["表示3,280円"], bubble: "保存して比較にも使えます" },
  ];
  const IMG = "data:image/png;base64,iVBORw0KGgo=";

  it("builds a text-only affiliate cover with PR label and sale burst, ignoring the product image", () => {
    const aff = buildCardSvg({ slide: affSlides[0], index: 0, slot: "affiliate", brandName: "くらしお得ラボ", themeName: "楽天お得・高コスパ日用品速報", productImage: IMG });
    assert.match(aff, /width="1080" height="1350"/);
    assert.match(aff, />PR</);
    assert.match(aff, /くらしお得ラボ/);
    assert.doesNotMatch(aff, /楽天お得・高コスパ日用品速報/);
    assert.match(aff, /高濃度洗剤/);
    assert.match(aff, /<tspan fill="#FFD60A">実質2,624円<\/tspan>/);
    assert.match(aff, />20倍</);
    assert.equal((aff.match(/<polygon /g) || []).length, 1);
    assert.doesNotMatch(aff, /<image/);
    assert.match(aff, /url\(#warmScene\)/);
    assert.match(aff, /filter="url\(#fiber\)"/);
    assert.match(aff, />表示価格</);
    assert.match(aff, />1,420件</);
    assert.match(aff, /ポイント20倍でお得/);
    assert.match(aff, /ここがお得＆注目メリット/);
    assert.match(aff, /大容量で補充の手間を軽減/);
    assert.match(aff, /こんな方におすすめ！/);
    assert.match(aff, /重たい洗剤を玄関で受け取りたい方/);

    const noImage = buildCardSvg({ slide: affSlides[0], index: 0, slot: "affiliate", brandName: "くらしお得ラボ", themeName: "楽天お得・高コスパ日用品速報" });
    assert.equal(noImage, aff);

    const val = buildCardSvg({ slide: { type: "cover", hook: "比べ方" }, index: 0, slot: "value", brandName: "くらしお得ラボ" });
    assert.doesNotMatch(val, />PR</);
  });

  it("renders a text-only product page and keeps price, review, and CTA free of images", () => {
    const [, product, price, review, cta] = affSlides.map((slide, index) =>
      buildCardSvg({ slide, index, slot: "affiliate", productImage: IMG })
    );
    assert.match(product, /url\(#warmScene\)/);
    assert.match(product, /filter="url\(#fiber\)"/);
    assert.match(product, /楽天24/);
    assert.match(product, /高濃度 洗濯洗剤/);
    assert.match(product, />4個</);
    assert.match(product, />1080ml</);
    assert.match(product, />無料</);
    assert.match(product, />1,420件</);
    assert.equal((product.match(/<polygon /g) || []).length, 1);
    assert.doesNotMatch(product, /<image/);
    assert.doesNotMatch(product, /円/);
    assert.doesNotMatch(product, /今回紹介する商品/);
    assert.match(price, />2,624</);
    assert.match(price, /ポイント込みの実質価格/);
    assert.match(price, /fill="#FFF1DF"/);
    assert.doesNotMatch(price, /<image/);
    assert.match(review, />4.65</);
    assert.match(review, /clipPath id="ratingClip"/);
    assert.match(review, /重い洗剤を玄関で受け取りたい人/);
    assert.doesNotMatch(review, /<image/);
    assert.match(cta, /<tspan fill="#FFD60A">返信欄<\/tspan>/);
    assert.match(cta, /保存して比較にも使えます/);
    assert.doesNotMatch(cta, /<image/);
    assert.match(cta, /url\(#warmScene\)/);
  });

  it("renders value point and CTA pages, and maps legacy bullet slides to points", () => {
    const point = buildCardSvg({
      slide: { type: "point", number: 2, heading: "レビューの数と評価", figure: "★4.65", circle: true, note: "1,420件のレビュー。", rows: [{ label: "件数", value: "1,420件" }], tip: "件数も見る" },
      index: 2,
      slot: "value",
    });
    assert.match(point, />POINT 02</);
    assert.match(point, /★4.65/);
    assert.match(point, /ワンポイント/);
    assert.match(point, /<path d="M/);

    const cta = buildCardSvg({
      slide: { type: "cta", kicker: "まとめ", recap: ["実質価格を出す", "容量で割る"], band: "保存しておくと便利です" },
      index: 4,
      slot: "value",
    });
    assert.match(cta, /容量で割る/);
    assert.match(cta, /保存しておくと便利です/);

    assert.deepEqual(normalizeSlide({ title: "比較手順", bullets: ["単価で比較"], highlight: "送料も確認" }), {
      type: "point",
      heading: "比較手順",
      figure: "",
      note: "単価で比較。送料も確認",
    });
  });

  it("renders real 1080x1350 PNG via @resvg/resvg-js in a temp directory", async () => {
    const tmpDir = await mkdtemp(path.join(os.tmpdir(), "threads-cards-"));
    try {
      const result = await renderCarouselCards({
        slides: [
          { type: "cover", kicker: "5と0のつく日に買う人へ", hook: "エントリーで\n+1倍", marker: "+1倍" },
          { type: "point", number: 1, heading: "楽天カードで+1倍", figure: "+1倍", note: "エントリーを忘れずに。" },
        ],
        slot: "value",
        outputDir: tmpDir,
        prefix: "test",
        now: new Date("2026-12-12T12:00:00+09:00"),
      });

      assert.equal(result.files.length, 2);
      const file = result.files[0];
      assert.equal(file.width, 1080);
      assert.equal(file.height, 1350);
      assert.ok(file.bytes > 10 * 1024, `expected >10KB, got ${file.bytes}`);
      assert.ok(result.fontFiles.length >= 1);

      const buf = await readFile(file.path);
      // PNG magic bytes: 89 50 4E 47 0D 0A 1A 0A
      assert.deepEqual([...buf.subarray(0, 8)], [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
    } finally {
      await rm(tmpDir, { recursive: true, force: true });
    }
  });

  it("prunes only YYYYMMDD-*.png older than 14 days", async () => {
    const tmpDir = await mkdtemp(path.join(os.tmpdir(), "threads-prune-"));
    try {
      await writeFile(path.join(tmpDir, "20261120-old-value-1.png"), "old");
      await writeFile(path.join(tmpDir, "20261210-new-value-1.png"), "new");
      await writeFile(path.join(tmpDir, "keep-me.txt"), "keep");

      const { deleted } = await pruneOldCards({
        outputDir: tmpDir,
        maxAgeDays: 14,
        now: new Date("2026-12-12T12:00:00+09:00"),
      });
      assert.deepEqual(deleted, ["20261120-old-value-1.png"]);
    } finally {
      await rm(tmpDir, { recursive: true, force: true });
    }
  });

  it("builds public URLs from override or GitHub raw SHA", () => {
    const rawUrls = buildPublicCardUrls({
      relativePaths: ["docs/cards/20261212-1.png"],
      commitSha: "abc1234",
    });
    assert.deepEqual(rawUrls, [
      "https://raw.githubusercontent.com/owaso30/threads-autopost/abc1234/docs/cards/20261212-1.png",
    ]);

    const pagesUrls = buildPublicCardUrls({
      relativePaths: ["docs/cards/20261212-1.png"],
      baseUrlOverride: "https://owaso30.github.io/threads-autopost/cards/",
    });
    assert.deepEqual(pagesUrls, [
      "https://owaso30.github.io/threads-autopost/cards/20261212-1.png",
    ]);
  });
});
