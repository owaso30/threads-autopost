import { execFile } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import {
  buildPublicCardUrls,
  fetchImageDataUri,
  pruneOldCards,
  renderCarouselCards,
} from "./cards.js";
import {
  DRY_RUN,
  loadNicheConfig,
  loadSaleCalendar,
  REPLY_DELAY_SEC,
  ROOT_DIR,
} from "./config.js";
import { getActiveRakutenEvents } from "./events.js";
import { generatePostDraft } from "./generate.js";
import { decidePostAction, resolveSlot } from "./schedule.js";
import { selectBestRakutenItem } from "./scoring.js";
import {
  loadOwnPosts,
  loadPendingReplies,
  saveOwnPosts,
  savePendingReplies,
} from "./store.js";
import { publishCarouselPost, publishReply, publishSinglePost } from "./threads.js";
import { hoursBetween } from "./time.js";

const execFileAsync = promisify(execFile);

function createMockSelection() {
  return {
    item: {
      itemCode: "mock:deal-001",
      itemName: "【スーパーDEAL】高濃度 洗濯洗剤 詰め替え 大容量 4個セット",
      itemPrice: 3280,
      pointRate: 20,
      effectivePrice: 2624,
      affiliateRate: 4.0,
      reviewAverage: 4.65,
      reviewCount: 1420,
      postageFlag: 0,
      isFreeShipping: true,
      shopName: "楽天24 公式ショップ",
      affiliateUrl: "https://hb.afl.rakuten.co.jp/hgc/mock-rakuten-deal-001/",
      imageUrl: "https://thumbnail.image.rakuten.co.jp/@0_mall/rakuten24/cabinet/mock-item.jpg?_ex=800x800",
    },
    score: 84.5,
    breakdown: { priceBand: 20, reviews: 20, dealValue: 29, commission: 6, seasonEvent: 9.5 },
    signals: { hasSuperDeal: true, hasBulk: true, hasHalfOff: false, hasCoupon: false, has1000Pokkiri: false },
    category: { id: "daily-deal", name: "日用品まとめ買い・スーパーDEAL" },
    candidateCount: 12,
  };
}

function createMockOpenAIClient() {
  return {
    chat: {
      completions: {
        create: async ({ messages }) => {
          const userPrompt = messages?.[1]?.content || "";
          if (userPrompt.includes("（engagement）")) {
            return {
              choices: [
                {
                  message: {
                    content: JSON.stringify({
                      parentText:
                        "お買い物マラソンで日用品をまとめ買いするとき、みなさんは洗剤とトイレットペーパーのどちらを優先して買い回り枠に入れますか？",
                      topicTag: "節約",
                    }),
                  },
                },
              ],
            };
          }
          if (userPrompt.includes("（value）")) {
            return {
              choices: [
                {
                  message: {
                    content: JSON.stringify({
                      parentText:
                        "スーパーDEALは「表示価格」で比べると損します。\n3,280円・20%還元なら656ポイント戻って実質2,624円。\nドラッグストアの特売と比べるときは、実質価格を容量で割った1回あたりの単価で見るのが確実です。\n送料無料ラインとポイント上限も一緒に確認を。\n買い物前に見返せるようまとめました。",
                      topicTag: "お得情報",
                      cover: {
                        kicker: "スーパーDEALで買う人へ",
                        hook: "表示価格で\n比べると損する",
                        marker: "表示価格",
                        badge: "計算式つき",
                      },
                      points: [
                        {
                          heading: "まず実質価格を出す",
                          figure: "3,280円−656pt",
                          note: "20%還元なら656ポイント。実質2,624円として比べます。",
                          rows: [
                            { label: "表示価格", value: "3,280円" },
                            { label: "還元ポイント", value: "656pt（20%）" },
                            { label: "実質価格", value: "2,624円" },
                          ],
                          tip: "還元はポイントなので、使い道まで決めておくと確実です。",
                        },
                        {
                          heading: "容量で割って比べる",
                          figure: "実質価格÷容量",
                          note: "店頭の特売も同じ1回あたりの単価にそろえると差がはっきりします。",
                          rows: [
                            { label: "楽天", value: "実質価格÷容量" },
                            { label: "店頭特売", value: "売価÷容量" },
                            { label: "そろえる単位", value: "1回・1mlあたり" },
                          ],
                          tip: "詰め替えと本体は容量が違うので別々に計算します。",
                        },
                        {
                          heading: "ポイント上限を確認",
                          note: "還元には上限がある商品も。まとめ買いで上限を超えないか先に見ておきます。",
                          rows: [
                            { label: "見る場所", value: "商品ページの注意書き" },
                            { label: "上限を超えたら", value: "注文を分ける" },
                          ],
                          tip: "エントリーが必要なキャンペーンは購入前に済ませます。",
                        },
                      ],
                    }),
                  },
                },
              ],
            };
          }
          return {
            choices: [
              {
                message: {
                  content: JSON.stringify({
                    parentText:
                      "洗剤のストック、1個あたりで計算してますか？\n大容量4個セットが表示3,280円、ポイント20倍で実質2,624円。\n1個あたり実質656円で、レビューは1,420件・★4.65。\n商品ページは返信に載せています。",
                    replyPitch:
                      "重たい液体洗剤を玄関まで届けてほしい人、買い回りの店舗数を1つ増やしたい日に向いています。容量と置き場所は購入前に確認を。",
                    topicTag: "楽天購入品",
                    cover: {
                      kicker: "洗剤をまとめ買いするなら",
                      lead: "大容量4個セットが",
                    },
                    fit_checks: [
                      "重たい洗剤を玄関で受け取りたい人",
                      "詰め替えのストックを切らしたくない人",
                      "買い回りの店舗数を増やしたい人",
                    ],
                  }),
                },
              },
            ],
          };
        },
      },
    },
  };
}

/**
 * Retry failed affiliate replies queued in pending_replies.json.
 */
export async function processPendingReplies({
  pendingReplies = [],
  now = new Date(),
  publishReplyFn = publishReply,
} = {}) {
  const remaining = [];
  const succeeded = [];
  const dropped = [];

  for (const item of pendingReplies) {
    if (!item?.parentId || !item?.replyText) continue;
    const ageHours = item.createdAt ? hoursBetween(item.createdAt, now) : 0;
    const attempts = Number(item.attempts || 0);

    if (ageHours >= 24 || attempts >= 3) {
      dropped.push(item);
      continue;
    }

    try {
      const res = await publishReplyFn({
        text: item.replyText,
        replyToId: item.parentId,
        delaySec: 0,
      });
      succeeded.push({ parentId: item.parentId, replyId: res.id });
    } catch {
      const nextAttempts = attempts + 1;
      if (nextAttempts >= 3) {
        dropped.push({ ...item, attempts: nextAttempts });
      } else {
        remaining.push({ ...item, attempts: nextAttempts, lastTriedAt: now.toISOString() });
      }
    }
  }

  return { remaining, succeeded, dropped };
}

/**
 * Ensure git author identity exists so CI/local commits do not fail with
 * "Author identity unknown" when user.name / user.email are unset.
 */
async function ensureGitIdentity(repoRoot) {
  const defaults = {
    name: "github-actions[bot]",
    email: "41898282+github-actions[bot]@users.noreply.github.com",
  };
  for (const [key, value] of [
    ["user.name", defaults.name],
    ["user.email", defaults.email],
  ]) {
    try {
      const { stdout } = await execFileAsync("git", ["config", "--get", key], { cwd: repoRoot });
      if (stdout.trim()) continue;
    } catch {
      // unset or empty
    }
    await execFileAsync("git", ["config", key, value], { cwd: repoRoot });
  }
}

/**
 * Commit and push generated carousel cards in docs/cards/ to GitHub so raw URLs resolve.
 */
export async function publishCardsToGit({ files = [], repoRoot = ROOT_DIR } = {}) {
  if (!Array.isArray(files) || files.length === 0) return null;

  await ensureGitIdentity(repoRoot);
  await execFileAsync("git", ["add", "docs/cards/"], { cwd: repoRoot });
  const diff = await execFileAsync("git", ["diff", "--cached", "--name-only"], { cwd: repoRoot });
  if (diff.stdout.trim()) {
    await execFileAsync("git", ["commit", "-m", "chore: publish carousel cards"], { cwd: repoRoot });
    await execFileAsync("git", ["pull", "--rebase", "--autostash", "origin", "main"], {
      cwd: repoRoot,
    });
    await execFileAsync("git", ["push"], { cwd: repoRoot });
  }
  const head = await execFileAsync("git", ["rev-parse", "HEAD"], { cwd: repoRoot });
  return head.stdout.trim();
}

/**
 * Execute the full 3-slot posting pipeline (supports dryRun and mock modes).
 */
export async function runPostPipeline({
  requestedSlot,
  force = false,
  dryRun = DRY_RUN,
  mock = false,
  now = new Date(),
  deps = {},
} = {}) {
  const {
    loadNicheConfigFn = loadNicheConfig,
    loadSaleCalendarFn = loadSaleCalendar,
    loadOwnPostsFn = loadOwnPosts,
    saveOwnPostsFn = saveOwnPosts,
    loadPendingRepliesFn = loadPendingReplies,
    savePendingRepliesFn = savePendingReplies,
    selectBestRakutenItemFn = mock ? async () => createMockSelection() : selectBestRakutenItem,
    generatePostDraftFn = generatePostDraft,
    renderCarouselCardsFn = renderCarouselCards,
    fetchImageDataUriFn = mock ? async () => "" : fetchImageDataUri,
    pruneOldCardsFn = pruneOldCards,
    buildPublicCardUrlsFn = buildPublicCardUrls,
    publishCardsToGitFn = publishCardsToGit,
    publishCarouselPostFn = publishCarouselPost,
    publishSinglePostFn = publishSinglePost,
    publishReplyFn = publishReply,
    openaiClient = mock ? createMockOpenAIClient() : null,
  } = deps;

  const [nicheConfig, calendar, ownPosts, pendingReplies] = await Promise.all([
    loadNicheConfigFn(),
    loadSaleCalendarFn(),
    loadOwnPostsFn(),
    loadPendingRepliesFn(),
  ]);

  if (!dryRun && pendingReplies.length > 0) {
    const retried = await processPendingReplies({
      pendingReplies,
      now,
      publishReplyFn,
    });
    await savePendingRepliesFn(retried.remaining);
    if (retried.succeeded.length > 0) {
      for (const s of retried.succeeded) {
        const post = ownPosts.find((p) => p.id === s.parentId);
        if (post) {
          post.replyIds = [...new Set([...(post.replyIds || []), s.replyId])];
        }
      }
      await saveOwnPostsFn(ownPosts);
    }
  }

  const resolvedSlot = resolveSlot({ requestedSlot, now });
  const eventInfo = getActiveRakutenEvents(now, calendar);
  const decision = decidePostAction({
    slot: resolvedSlot,
    ownPosts,
    eventInfo,
    now,
    force,
  });

  if (decision.action === "skip") {
    return { status: "skipped", reason: decision.reason, decision };
  }

  const targetSlot = decision.targetSlot;
  let selection = null;
  if (targetSlot === "affiliate") {
    selection = await selectBestRakutenItemFn({
      nicheConfig,
      eventInfo,
      ownPosts,
      now,
    });
    if (!selection?.item) {
      return {
        status: "skipped",
        reason: "no_eligible_rakuten_item",
        slot: targetSlot,
      };
    }
  }

  const draft = await generatePostDraftFn({
    slot: targetSlot,
    nicheConfig,
    eventInfo,
    item: selection?.item || null,
    recentPosts: ownPosts,
    now,
    openaiClient,
  });

  let cardFiles = [];
  let tempDir = null;
  let slides = Array.isArray(draft.slides) ? draft.slides : [];
  let productImage = "";
  if (targetSlot === "affiliate" && slides.length > 0) {
    productImage = selection?.item?.imageUrl ? await fetchImageDataUriFn(selection.item.imageUrl) : "";
    if (!productImage) slides = slides.filter((s) => s.type !== "product");
  }
  const shouldRenderCards =
    (targetSlot === "value" || targetSlot === "affiliate") && slides.length > 0;

  try {
    if (shouldRenderCards) {
      if (dryRun && !deps.cardOutputDir) {
        tempDir = await mkdtemp(path.join(os.tmpdir(), "threads-dryrun-"));
      }
      const outputDir = deps.cardOutputDir || tempDir || "docs/cards";

      if (!dryRun) {
        await pruneOldCardsFn({ outputDir, maxAgeDays: 14, now });
      }

      const rendered = await renderCarouselCardsFn({
        slides,
        slot: targetSlot,
        productImage,
        brandName: nicheConfig.brandName || nicheConfig.themeName,
        themeName: nicheConfig.themeName,
        outputDir,
        now,
      });
      cardFiles = rendered.files || [];
    }

    if (dryRun) {
      return {
        status: "dry_run",
        slot: targetSlot,
        switchedFrom: decision.action === "switch" ? resolvedSlot : null,
        angle: draft.angle,
        topicTag: draft.topicTag,
        parentText: draft.parentText,
        replyText: draft.replyText,
        productImageEmbedded: Boolean(productImage),
        cardFiles: cardFiles.map((f) => ({
          path: tempDir ? null : f.path,
          fileName: f.fileName,
          width: f.width,
          height: f.height,
          bytes: f.bytes,
        })),
        itemSummary: selection
          ? {
              itemCode: selection.item.itemCode,
              itemName: selection.item.itemName,
              itemPrice: selection.item.itemPrice,
              effectivePrice: selection.item.effectivePrice,
              score: selection.score,
            }
          : null,
        guardrailOk: true,
      };
    }

    let imageUrls = [];
    if (cardFiles.length > 0) {
      const baseUrlOverride = process.env.CAROUSEL_IMAGE_BASE_URL || "";
      let commitSha = "main";
      if (!baseUrlOverride && process.env.PUBLISH_CARDS_TO_GIT === "true") {
        commitSha = (await publishCardsToGitFn({ files: cardFiles })) || "main";
      }
      imageUrls = buildPublicCardUrlsFn({
        relativePaths: cardFiles.map((f) => f.relativePath),
        commitSha,
        baseUrlOverride,
      });
    }

    if (targetSlot === "affiliate" && !productImage && selection?.item?.imageUrl) {
      imageUrls.splice(imageUrls.length > 0 ? 1 : 0, 0, selection.item.imageUrl);
    }

    const published =
      imageUrls.length > 0
        ? await publishCarouselPostFn({
            text: draft.parentText,
            topicTag: draft.topicTag,
            imageUrls,
          })
        : await publishSinglePostFn({
            text: draft.parentText,
            topicTag: draft.topicTag,
          });

    const replyIds = [];
    if (targetSlot === "affiliate" && draft.replyText) {
      try {
        const replyRes = await publishReplyFn({
          text: draft.replyText,
          replyToId: published.id,
          delaySec: REPLY_DELAY_SEC,
        });
        replyIds.push(replyRes.id);
      } catch {
        const currentPending = await loadPendingRepliesFn();
        currentPending.push({
          parentId: published.id,
          replyText: draft.replyText,
          attempts: 1,
          createdAt: now.toISOString(),
        });
        await savePendingRepliesFn(currentPending);
      }
    }

    const record = {
      id: published.id,
      replyIds,
      slot: targetSlot,
      angle: draft.angle || null,
      categoryId: selection?.category?.id || null,
      topicTag: draft.topicTag,
      parentText: draft.parentText,
      replyText: draft.replyText || "",
      mediaTypeUsed: published.mediaTypeUsed,
      publishedImageCount: published.publishedImageCount,
      itemCode: selection?.item?.itemCode || null,
      itemName: selection?.item?.itemName || null,
      shopName: selection?.item?.shopName || null,
      affiliateUrl: selection?.item?.affiliateUrl || null,
      score: selection?.score ?? null,
      postedAt: now.toISOString(),
      metrics: { views: 0, likes: 0, replies: 0, reposts: 0, quotes: 0, shares: 0, organicReplies: 0, engagementScore: 0, engagementRate: 0 },
      verdict: "pending",
    };

    ownPosts.unshift(record);
    await saveOwnPostsFn(ownPosts);

    return {
      status: "published",
      post: record,
    };
  } finally {
    if (tempDir) {
      await rm(tempDir, { recursive: true, force: true });
    }
  }
}
