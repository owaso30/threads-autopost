/**
 * @fileoverview 3 スロット投稿パイプラインの統合オーケストレータ。
 *
 * 責務:
 * - 投稿前の未送信リプライキュー（`pending_replies.json`）のリカバリ実行
 * - スロット解決・70:30 比率ゲート判定・楽天商品選定（`affiliate` のみ）
 * - OpenAI による下書き生成＋ガードレール検証
 * - `affiliate` 時の 1 枚完結 PNG カードレンダリング・14 日清掃・`docs/cards/` Git push
 * - Threads 公開・遅延リプライ送信（失敗時は再送キューへ登録）・`own_posts.json` 保存
 * - `dryRun` および `mock` モードによる安全なオフライン検証サポート
 *
 * 注意点:
 * - `dryRun` 時は一時ディレクトリ（または指定 `--out`）へレンダリングし、ワークツリー・本番データ・Git 履歴を一切汚さない。
 * - 全外部依存は `deps` 引数経由で DI 可能にしており、単体テストでネットワーク・FS 副作用なしに検証できる。
 */

import { execFile } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { publishCarouselPost, publishReply, publishSinglePost } from "../clients/threads.js";
import {
  buildPublicCardUrls,
  pruneOldCards,
  renderCarouselCards,
} from "../content/cards.js";
import { getActiveRakutenEvents } from "../content/events.js";
import { generatePostDraft } from "../content/generate.js";
import { selectBestRakutenItem } from "../content/scoring.js";
import {
  DRY_RUN,
  loadNicheConfig,
  loadSaleCalendar,
  REPLY_DELAY_SEC,
  ROOT_DIR,
} from "../core/config.js";
import {
  loadOwnPosts,
  loadPendingReplies,
  saveOwnPosts,
  savePendingReplies,
} from "../core/store.js";
import { hoursBetween } from "../core/time.js";
import { decidePostAction, resolveSlot } from "./schedule.js";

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
          const isStatement = userPrompt.includes("非問いかけモード");
          if (userPrompt.includes("（engagement")) {
            return {
              choices: [
                {
                  message: {
                    content: JSON.stringify({
                      parentText: isStatement
                        ? "安いからと買った日用品ほど、\nなぜか棚の奥で余りがちですよね。\n\n結局いちばんコスパが良いのは、\n毎日迷わず手に取れる定番品だったりします。\n\n少し高くても、使い切れるもののほうが満足度は高いです。"
                        : "安いからと買った日用品ほど、\nなぜか棚の奥で余りがちですよね。\n\n結局いちばんコスパが良いのは、\n毎日迷わず手に取れる定番品だったりします。\n\nみなさんが『安さより定番に戻した』日用品は何ですか？",
                      topicTag: "節約",
                    }),
                  },
                },
              ],
            };
          }
          if (userPrompt.includes("（value")) {
            return {
              choices: [
                {
                  message: {
                    content: JSON.stringify({
                      parentText: isStatement
                        ? "★4.5の高評価でも、星1〜2のレビューを\n開くと急に買う気が冷める瞬間ってありますよね。\n\n『梱包が雑』くらいならまだしも、\n『写真と別物』『2回で壊れた』が並ぶときは要注意です。\n\n星の数だけでなく低評価の理由まで見ておくと安心です。"
                        : "★4.5の高評価でも、星1〜2のレビューを\n開くと急に買う気が冷める瞬間ってありますよね。\n\n『梱包が雑』くらいならまだしも、\n『写真と別物』『2回で壊れた』が並ぶときは要注意です。\n\nみなさんは星の数と低評価の中身、どちらを先に見ていますか？",
                      topicTag: "お得情報",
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
                      "重たい洗剤、玄関まで届く\n\n大容量4個セットなら\n補充の回数を減らせます。\n実質2,624円、レビュー1,420件。\n\n商品ページは返信に載せています。",
                    replyPitch:
                      "重い詰め替えを何度も運ぶのがしんどい人に合いやすいです。置き場の広さと、買い回りの店舗数に入れるかはページで確認してみてください。",
                    topicTag: "楽天購入品",
                    cover: {
                      kicker: "洗剤をまとめ買いするなら",
                      lead: "大容量4個セットが",
                    },
                    deal_badge: "ポイント20倍でお得",
                    merits: [
                      "ポイント20倍で実質2,624円・1個約656円",
                      "大容量4個セットで補充の手間を軽減",
                    ],
                    fit_checks: [
                      "重たい洗剤を玄関で受け取りたい方",
                      "詰め替えのストックを切らしたくない方",
                      "買い回りの店舗数を増やしたい方",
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
 * `pending_replies.json` に保留されている未送信リプライを再送する。
 * 経過 24 時間以上または試行 3 回以上のアイテムは破棄（`dropped`）する。
 *
 * @param {Object} [params={}] - `{ pendingReplies, now, publishReplyFn }`
 * @returns {Promise<{ remaining: Array<Object>, succeeded: Array<Object>, dropped: Array<Object> }>}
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
      // 未設定時は CI 用フォールバックを設定する
    }
    await execFileAsync("git", ["config", key, value], { cwd: repoRoot });
  }
}

/**
 * `docs/cards/` に生成されたカード PNG を Git コミット＆プッシュし、公開 raw URL が解決できる状態にする。
 *
 * @param {Object} [params={}] - `{ files, repoRoot }`
 * @returns {Promise<string|null>} プッシュ後の HEAD コミット SHA。対象ファイルなし時は `null`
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
 * 3 スロット対応の投稿パイプラインを実行する（`dryRun` / `mock` / 本番公開に対応）。
 *
 * @param {Object} [params={}] - 実行オプションおよびテスト用 `deps`
 * @returns {Promise<Object>} 実行結果（`status: "published" | "dry_run" | "skipped"`）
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
    ...(deps.closingTone ? { closingTone: deps.closingTone } : {}),
    ...(deps.randomFn ? { randomFn: deps.randomFn } : {}),
  });

  let cardFiles = [];
  let tempDir = null;
  const slides = Array.isArray(draft.slides) ? draft.slides : [];
  const shouldRenderCards = targetSlot === "affiliate" && slides.length > 0;

  try {
    if (shouldRenderCards) {
      // dry-run で出力先未指定の場合はワークツリーを汚さないよう OS 一時ディレクトリへ出力し、終了時に削除する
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
        closingTone: draft.closingTone ?? null,
        topicTag: draft.topicTag,
        parentText: draft.parentText,
        replyText: draft.replyText,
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
      // Threads API が画像を取得できるよう、CAROUSEL_IMAGE_BASE_URL 未指定時は事前に GitHub へ push する
      if (!baseUrlOverride && process.env.PUBLISH_CARDS_TO_GIT === "true") {
        commitSha = (await publishCardsToGitFn({ files: cardFiles })) || "main";
      }
      imageUrls = buildPublicCardUrlsFn({
        relativePaths: cardFiles.map((f) => f.relativePath),
        commitSha,
        baseUrlOverride,
      });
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
        // 遅延リプライの一時失敗時は親投稿の成果を失わないよう再送キューへ退避する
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
      metrics: {
        views: 0,
        likes: 0,
        replies: 0,
        reposts: 0,
        quotes: 0,
        shares: 0,
        organicReplies: 0,
        engagementScore: 0,
        engagementRate: 0,
      },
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
