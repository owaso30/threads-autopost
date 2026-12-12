import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import {
  buildCardSvg,
  buildPublicCardUrls,
  escapeXml,
  pruneOldCards,
  renderCarouselCards,
  wrapJapaneseText,
} from "../src/cards.js";

describe("cards & resvg rendering", () => {
  it("escapes XML and wraps Japanese/ASCII text cleanly", () => {
    assert.equal(escapeXml(`<a & "b">`), "&lt;a &amp; &quot;b&quot;&gt;");
    const lines = wrapJapaneseText("お買い物マラソン2026年12月の攻略ポイントまとめ", 10);
    assert.ok(lines.length >= 2);
    assert.ok(lines.every((l) => l.length > 0));
  });

  it("builds valid 1080x1350 SVG for affiliate and value slots", () => {
    const svg = buildCardSvg({
      slide: {
        title: "スーパーDEAL実質価格",
        badge: "30%還元",
        bullets: ["表示価格 3,980円", "還元後 2,786円相当"],
        highlight: "買い回り併用でさらに高還元",
      },
      index: 0,
      total: 2,
      slot: "affiliate",
      brandName: "くらしお得ラボ",
      themeName: "楽天お得・高コスパ日用品速報",
    });
    assert.match(svg, /width="1080" height="1350"/);
    assert.match(svg, /PR \| 30%還元/);
    assert.match(svg, /くらしお得ラボ/);
    assert.doesNotMatch(svg, /楽天お得・高コスパ日用品速報/);
    assert.match(svg, /1 \/ 2/);
  });

  it("renders real 1080x1350 PNG via @resvg/resvg-js in a temp directory", async () => {
    const tmpDir = await mkdtemp(path.join(os.tmpdir(), "threads-cards-"));
    try {
      const result = await renderCarouselCards({
        slides: [
          {
            title: "5と0のつく日ポイント最適化",
            badge: "保存版",
            bullets: ["楽天カード利用で+1倍", "エントリーを忘れずに実施"],
            highlight: "上限ポイントと購入額のバランスを確認",
          },
        ],
        slot: "value",
        outputDir: tmpDir,
        prefix: "test",
        now: new Date("2026-12-12T12:00:00+09:00"),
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
