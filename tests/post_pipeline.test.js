import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { loadNicheConfig, loadSaleCalendar } from "../src/config.js";
import { processPendingReplies, runPostPipeline } from "../src/post.js";

describe("post pipeline & pending reply recovery", async () => {
  const nicheConfig = await loadNicheConfig();
  const calendar = await loadSaleCalendar();

  function baseDeps(overrides = {}) {
    const savedPosts = [];
    const savedPending = [];
    return {
      savedPosts,
      savedPending,
      deps: {
        loadNicheConfigFn: async () => nicheConfig,
        loadSaleCalendarFn: async () => calendar,
        loadOwnPostsFn: async () => [],
        saveOwnPostsFn: async (posts) => {
          savedPosts.splice(0, savedPosts.length, ...posts);
        },
        loadPendingRepliesFn: async () => [],
        savePendingRepliesFn: async (items) => {
          savedPending.splice(0, savedPending.length, ...items);
        },
        pruneOldCardsFn: async () => ({ deleted: [] }),
        renderCarouselCardsFn: async () => ({
          files: [
            { path: "/tmp/1.png", relativePath: "docs/cards/1.png", fileName: "1.png", width: 1080, height: 1350, bytes: 20000 },
            { path: "/tmp/2.png", relativePath: "docs/cards/2.png", fileName: "2.png", width: 1080, height: 1350, bytes: 20000 },
          ],
          fontFiles: ["mock.ttf"],
        }),
        publishSinglePostFn: async () => ({ id: "pub-single-1", mediaTypeUsed: "TEXT", publishedImageCount: 0 }),
        publishCarouselPostFn: async ({ imageUrls }) => ({
          id: "pub-carousel-1",
          mediaTypeUsed: "CAROUSEL",
          publishedImageCount: imageUrls.length,
        }),
        publishReplyFn: async () => ({ id: "pub-reply-1", mediaTypeUsed: "TEXT", publishedImageCount: 0 }),
        ...overrides,
      },
    };
  }

  it("runs engagement, value, and affiliate slots with mock deps", async () => {
    for (const slot of ["engagement", "value", "affiliate"]) {
      let renderCalls = 0;
      const base = baseDeps();
      const { deps, savedPosts } = base;
      const render = deps.renderCarouselCardsFn;
      deps.renderCarouselCardsFn = async (args) => {
        renderCalls += 1;
        return render(args);
      };
      const res = await runPostPipeline({
        requestedSlot: slot,
        force: true,
        dryRun: false,
        mock: true,
        now: new Date("2026-12-12T20:00:00+09:00"),
        deps,
      });
      assert.equal(res.status, "published");
      assert.equal(res.post.slot, slot);
      assert.equal(savedPosts.length, 1);
      if (slot === "affiliate") {
        assert.equal(res.post.publishedImageCount, 3);
        assert.deepEqual(res.post.replyIds, ["pub-reply-1"]);
        assert.match(res.post.parentText, /#PR$/);
        assert.doesNotMatch(res.post.parentText, /^【PR】/);
      } else {
        assert.equal(renderCalls, 0);
        assert.equal(res.post.publishedImageCount, 0);
        assert.match(res.post.parentText, /[？?]$/);
      }
    }
  });

  async function runAffiliateCapture(extraDeps = {}) {
    let capturedUrls = [];
    let capturedSlides = [];
    let capturedImage = null;
    const prevBase = process.env.CAROUSEL_IMAGE_BASE_URL;
    process.env.CAROUSEL_IMAGE_BASE_URL = "https://example.github.io/cards";
    try {
      const { deps } = baseDeps({
        ...extraDeps,
        renderCarouselCardsFn: async ({ slides, productImage }) => {
          capturedSlides = slides;
          capturedImage = productImage;
          return {
            files: slides.map((_, i) => ({
              path: `/tmp/${i + 1}.png`,
              relativePath: `docs/cards/${i + 1}.png`,
              fileName: `${i + 1}.png`,
              width: 1080,
              height: 1350,
              bytes: 20000,
            })),
            fontFiles: ["mock.ttf"],
          };
        },
        publishCarouselPostFn: async ({ imageUrls }) => {
          capturedUrls = imageUrls;
          return { id: "pub-order-1", mediaTypeUsed: "CAROUSEL", publishedImageCount: imageUrls.length };
        },
      });
      await runPostPipeline({
        requestedSlot: "affiliate",
        force: true,
        dryRun: false,
        mock: true,
        now: new Date("2026-12-12T20:00:00+09:00"),
        deps,
      });
    } finally {
      if (prevBase === undefined) delete process.env.CAROUSEL_IMAGE_BASE_URL;
      else process.env.CAROUSEL_IMAGE_BASE_URL = prevBase;
    }
    return { capturedUrls, capturedSlides, capturedImage };
  }

  it("renders the Rakuten product image into page 2 when it can be fetched", async () => {
    const img = "data:image/jpeg;base64,/9j/4AAQ";
    const { capturedUrls, capturedSlides, capturedImage } = await runAffiliateCapture({
      fetchImageDataUriFn: async (url) => (/thumbnail\.image\.rakuten\.co\.jp/.test(url) ? img : ""),
    });
    assert.deepEqual(capturedSlides.map((s) => s.type), ["cover", "product", "price", "review", "cta"]);
    assert.equal(capturedImage, img);
    assert.equal(capturedUrls.length, 5);
    assert.ok(capturedUrls.every((u) => u.startsWith("https://example.github.io/cards/")));
  });

  it("falls back to the raw product photo at page 2 when the image cannot be embedded", async () => {
    const { capturedUrls, capturedSlides, capturedImage } = await runAffiliateCapture();
    assert.deepEqual(capturedSlides.map((s) => s.type), ["cover", "price", "review", "cta"]);
    assert.equal(capturedImage, "");
    assert.equal(capturedUrls[0], "https://example.github.io/cards/1.png");
    assert.match(capturedUrls[1], /thumbnail\.image\.rakuten\.co\.jp/);
    assert.equal(capturedUrls.length, 5);
  });

  it("queues failed affiliate reply into pending_replies and recovers it later", async () => {
    const { deps, savedPending } = baseDeps({
      publishReplyFn: async () => {
        throw new Error("temporary network error");
      },
    });

    const res = await runPostPipeline({
      requestedSlot: "affiliate",
      force: true,
      dryRun: false,
      mock: true,
      now: new Date("2026-12-12T20:00:00+09:00"),
      deps,
    });
    assert.equal(res.status, "published");
    assert.deepEqual(res.post.replyIds, []);
    assert.equal(savedPending.length, 1);
    assert.equal(savedPending[0].parentId, "pub-carousel-1");

    const recovery = await processPendingReplies({
      pendingReplies: [
        ...savedPending,
        { parentId: "expired", replyText: "old", attempts: 3, createdAt: "2026-12-12T10:00:00+09:00" },
      ],
      now: new Date("2026-12-12T20:30:00+09:00"),
      publishReplyFn: async () => ({ id: "recovered-reply-1" }),
    });
    assert.equal(recovery.succeeded.length, 1);
    assert.equal(recovery.succeeded[0].replyId, "recovered-reply-1");
    assert.equal(recovery.remaining.length, 0);
    assert.equal(recovery.dropped.length, 1);
  });

  it("skips safely when no eligible Rakuten item is found", async () => {
    const { deps, savedPosts } = baseDeps({
      selectBestRakutenItemFn: async () => null,
    });
    const res = await runPostPipeline({
      requestedSlot: "affiliate",
      force: true,
      dryRun: false,
      mock: false,
      now: new Date("2026-12-12T20:00:00+09:00"),
      deps,
    });
    assert.equal(res.status, "skipped");
    assert.equal(res.reason, "no_eligible_rakuten_item");
    assert.equal(savedPosts.length, 0);
  });

  it("calls publishCardsToGit hook when PUBLISH_CARDS_TO_GIT=true", async () => {
    const prevPub = process.env.PUBLISH_CARDS_TO_GIT;
    const prevBase = process.env.CAROUSEL_IMAGE_BASE_URL;
    process.env.PUBLISH_CARDS_TO_GIT = "true";
    process.env.CAROUSEL_IMAGE_BASE_URL = "";

    let gitCalled = false;
    let capturedUrls = [];
    try {
      const { deps } = baseDeps({
        publishCardsToGitFn: async () => {
          gitCalled = true;
          return "deadbeef";
        },
        publishCarouselPostFn: async ({ imageUrls }) => {
          capturedUrls = imageUrls;
          return { id: "pub-git-1", mediaTypeUsed: "CAROUSEL", publishedImageCount: imageUrls.length };
        },
      });
      await runPostPipeline({
        requestedSlot: "affiliate",
        force: true,
        dryRun: false,
        mock: true,
        now: new Date("2026-12-12T20:00:00+09:00"),
        deps,
      });
      assert.equal(gitCalled, true);
      assert.match(capturedUrls[0], /raw\.githubusercontent\.com\/owaso30\/threads-autopost\/deadbeef\/docs\/cards\/1\.png/);
    } finally {
      if (prevPub === undefined) delete process.env.PUBLISH_CARDS_TO_GIT;
      else process.env.PUBLISH_CARDS_TO_GIT = prevPub;
      if (prevBase === undefined) delete process.env.CAROUSEL_IMAGE_BASE_URL;
      else process.env.CAROUSEL_IMAGE_BASE_URL = prevBase;
    }
  });

  it("passes nicheConfig.brandName to renderCarouselCardsFn", async () => {
    let capturedRenderArgs = null;
    const { deps } = baseDeps({
      renderCarouselCardsFn: async (args) => {
        capturedRenderArgs = args;
        return {
          files: [
            { path: "/tmp/1.png", relativePath: "docs/cards/1.png", fileName: "1.png", width: 1080, height: 1350, bytes: 20000 },
          ],
          fontFiles: ["mock.ttf"],
        };
      },
    });
    await runPostPipeline({
      requestedSlot: "affiliate",
      force: true,
      dryRun: true,
      mock: true,
      now: new Date("2026-12-12T20:00:00+09:00"),
      deps,
    });
    assert.equal(capturedRenderArgs?.brandName, "くらしお得ラボ");
    assert.equal(capturedRenderArgs?.themeName, nicheConfig.themeName);
  });
});
