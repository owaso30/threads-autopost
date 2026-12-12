import { readFile } from "node:fs/promises";
import path from "node:path";
import { imageBufferToDataUri } from "./cards.js";
import { analyzePlaybook } from "./analyze.js";
import { loadNicheConfig } from "./config.js";
import { refreshAccountInsights, refreshPostInsights } from "./insights.js";
import { runPostPipeline } from "./post.js";
import {
  loadAccountInsights,
  loadOwnPosts,
  loadPlaybook,
  loadPendingReplies,
  saveAccountInsights,
  saveOwnPosts,
  savePendingReplies,
  savePlaybook,
  saveWinners,
} from "./store.js";
import { processPendingReplies } from "./post.js";

function parseArgs(argv) {
  const args = argv.slice(2);
  const command = args[0] && !args[0].startsWith("--") ? args[0] : "post";
  let slot = "auto";
  let force = false;
  let dryRun = process.env.DRY_RUN === "true";
  let mock = false;
  let outDir = "";
  let image = "";

  for (let i = 0; i < args.length; i += 1) {
    const a = args[i];
    if (a === "--image" && args[i + 1]) {
      image = args[i + 1];
      i += 1;
    } else if (a === "--out" && args[i + 1]) {
      outDir = args[i + 1];
      i += 1;
    } else if (a.startsWith("--out=")) {
      outDir = a.slice("--out=".length);
    } else if (a === "--force") force = true;
    else if (a === "--dry-run") dryRun = true;
    else if (a === "--mock") mock = true;
    else if (a === "--slot" && args[i + 1]) {
      slot = args[i + 1];
      i += 1;
    } else if (a.startsWith("--slot=")) {
      slot = a.slice("--slot=".length);
    }
  }

  return { command, slot, force, dryRun, mock, outDir, image };
}

async function runInsights() {
  const [ownPosts, accountInsights] = await Promise.all([
    loadOwnPosts(),
    loadAccountInsights(),
  ]);
  const postRes = await refreshPostInsights({ ownPosts });
  await saveOwnPosts(postRes.posts);

  let accountRes = null;
  try {
    accountRes = await refreshAccountInsights({ accountInsights });
    await saveAccountInsights(accountRes.daily);
  } catch (err) {
    console.warn("Account Insights スキップ:", err?.message || err);
  }

  console.log(`Insights 更新完了: 投稿${postRes.updatedCount}件更新`);
  return { postRes, accountRes };
}

async function runAnalyze() {
  const [ownPosts, accountInsights, nicheConfig, existingPlaybook] = await Promise.all([
    loadOwnPosts(),
    loadAccountInsights(),
    loadNicheConfig(),
    loadPlaybook(),
  ]);

  const { playbook, winners } = analyzePlaybook({
    ownPosts,
    accountInsights,
    nicheConfig,
    existingPlaybook,
  });

  await Promise.all([savePlaybook(playbook), saveWinners(winners)]);
  console.log(
    `Playbook 分析完了: 勝ちパターン=${winners.length}件 (gate=${playbook.learned.minSampleGate})`
  );
  return { playbook, winners };
}

async function runLearn({ dryRun }) {
  if (!dryRun) {
    const pending = await loadPendingReplies();
    if (pending.length > 0) {
      const ownPosts = await loadOwnPosts();
      const retried = await processPendingReplies({ pendingReplies: pending });
      await savePendingReplies(retried.remaining);
      if (retried.succeeded.length > 0) {
        for (const s of retried.succeeded) {
          const post = ownPosts.find((p) => p.id === s.parentId);
          if (post) post.replyIds = [...new Set([...(post.replyIds || []), s.replyId])];
        }
        await saveOwnPosts(ownPosts);
      }
    }
  }

  await runInsights();
  return runAnalyze();
}

async function runDryRun({ slot, mock, outDir, image }) {
  const autoMock =
    mock || !process.env.OPENAI_API_KEY || !process.env.RAKUTEN_APPLICATION_ID;
  console.log(`[DRY-RUN] mode=${autoMock ? "mock" : "live-api"}`);
  const slots = slot === "all" ? ["engagement", "value", "affiliate"] : [slot === "auto" ? undefined : slot];

  const deps = {};
  if (outDir) deps.cardOutputDir = path.resolve(outDir);
  if (image) {
    const dataUri = imageBufferToDataUri(await readFile(image));
    deps.fetchImageDataUriFn = async () => dataUri;
  }

  const results = [];
  for (const target of slots) {
    const res = await runPostPipeline({
      requestedSlot: target,
      force: true,
      dryRun: true,
      mock: autoMock,
      deps,
    });
    results.push(res);
    const cardSummary = (res.cardFiles || [])
      .map((c) => `${c.path || c.fileName}(${c.width}x${c.height},${c.bytes}B)`)
      .join(", ");
    const itemLog = res.itemSummary
      ? ` item=${res.itemSummary.itemName}(${res.itemSummary.itemPrice}円,score=${res.itemSummary.score})`
      : "";
    console.log(
      `[DRY-RUN] slot=${res.slot} topic=${res.topicTag} parent=${res.parentText?.length || 0}字 reply=${res.replyText?.length || 0}字${itemLog} cards=${cardSummary || "none"} guardrail=${res.guardrailOk}`
    );
    if (outDir && res.parentText) {
      console.log(`--- parent ---\n${res.parentText}`);
      if (res.replyText) console.log(`--- reply ---\n${res.replyText}`);
    }
  }
  return results;
}

async function main() {
  const { command, slot, force, dryRun, mock, outDir, image } = parseArgs(process.argv);
  const requestedSlot = slot === "auto" ? undefined : slot;

  switch (command) {
    case "post": {
      const res = await runPostPipeline({ requestedSlot, force, dryRun, mock });
      console.log(`post 結果: status=${res.status}${res.reason ? ` (${res.reason})` : ""}`);
      return;
    }
    case "insights":
      await runInsights();
      return;
    case "analyze":
      await runAnalyze();
      return;
    case "learn":
      await runLearn({ dryRun });
      return;
    case "dry-run":
      await runDryRun({ slot, mock, outDir, image });
      return;
    default:
      throw new Error(`不明なコマンド: ${command} (post|learn|insights|analyze|dry-run)`);
  }
}

main().catch((err) => {
  console.error("CLI エラー:", err?.message || err);
  process.exit(1);
});
