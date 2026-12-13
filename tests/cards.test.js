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
  pruneOldCards,
  renderCarouselCards,
  splitEmphasisRuns,
  wrapJapaneseText,
} from "../src/content/cards.js";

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

  it("splits numeric emphasis runs for price/rating typography", () => {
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

  const coverSlide = {
    type: "cover",
    kicker: "洗剤をまとめ買いするなら",
    name: "高濃度洗剤",
    hook: "実質2,624円",
    marker: "実質2,624円",
    dealBadge: "ポイント20倍でお得",
    burst: { top: "ポイント", main: "20倍" },
    facts: [
      { label: "表示価格", value: "3,280円" },
      { label: "レビュー", value: "1,420件" },
      { label: "送料", value: "無料" },
    ],
    merits: ["ポイント20倍で実質2,624円", "大容量で補充の手間を軽減"],
    fitChecks: ["重たい洗剤を玄関で受け取りたい方", "買い回りの店舗数を増やしたい方"],
  };
  const IMG = "data:image/png;base64,iVBORw0KGgo=";

  it("builds a text-only affiliate cover with PR label and sale burst, ignoring product images", () => {
    const aff = buildCardSvg({
      slide: coverSlide,
      slot: "affiliate",
      brandName: "くらしお得ラボ",
      themeName: "楽天お得・高コスパ日用品速報",
      productImage: IMG,
    });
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

    const noImage = buildCardSvg({
      slide: coverSlide,
      slot: "affiliate",
      brandName: "くらしお得ラボ",
      themeName: "楽天お得・高コスパ日用品速報",
    });
    assert.equal(noImage, aff);
  });

  it("rejects non-affiliate card rendering and supports fallback without burst", () => {
    assert.throws(
      () => buildCardSvg({ slide: coverSlide, slot: "value", brandName: "くらしお得ラボ" }),
      /非アフィリエイトスロット/
    );

    const noBurst = buildCardSvg({
      slide: {
        ...coverSlide,
        hook: "1,000円",
        marker: "1,000円",
        burst: null,
        fitChecks: [],
      },
      slot: "affiliate",
    });
    assert.doesNotMatch(noBurst, /<polygon /);
    assert.match(noBurst, /ここがお得＆注目メリット/);
  });

  it("renders real 1080x1350 affiliate cover PNG via @resvg/resvg-js in a temp directory", async () => {
    const tmpDir = await mkdtemp(path.join(os.tmpdir(), "threads-cards-"));
    try {
      const result = await renderCarouselCards({
        slides: [coverSlide],
        slot: "affiliate",
        brandName: "くらしお得ラボ",
        outputDir: tmpDir,
        prefix: "test",
        now: new Date("2026-12-12T20:15:00+09:00"),
      });

      assert.equal(result.files.length, 1);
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
      await writeFile(path.join(tmpDir, "20261120-old-affiliate-1.png"), "old");
      await writeFile(path.join(tmpDir, "20261210-new-affiliate-1.png"), "new");
      await writeFile(path.join(tmpDir, "keep-me.txt"), "keep");

      const { deleted } = await pruneOldCards({
        outputDir: tmpDir,
        maxAgeDays: 14,
        now: new Date("2026-12-12T12:00:00+09:00"),
      });
      assert.deepEqual(deleted, ["20261120-old-affiliate-1.png"]);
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
