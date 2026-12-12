import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { DATA_DIR, OWN_POSTS_MAX } from "./config.js";

export function dataPath(name) {
  return path.join(DATA_DIR, name);
}

export async function readJson(name, fallback) {
  try {
    const raw = await readFile(dataPath(name), "utf8");
    return JSON.parse(raw);
  } catch (err) {
    if (err && err.code === "ENOENT" && fallback !== undefined) {
      return fallback;
    }
    throw err;
  }
}

export async function writeJson(name, value) {
  await mkdir(DATA_DIR, { recursive: true });
  await writeFile(dataPath(name), `${JSON.stringify(value, null, 2)}\n`, "utf8");
}

export async function loadOwnPosts() {
  const data = await readJson("own_posts.json", { version: 2, posts: [] });
  return Array.isArray(data.posts) ? data.posts : [];
}

export async function saveOwnPosts(posts) {
  const capped = Array.isArray(posts) ? posts.slice(0, OWN_POSTS_MAX) : [];
  await writeJson("own_posts.json", { version: 2, posts: capped });
}

export async function loadPlaybook() {
  return readJson("playbook.json", {
    version: 2,
    updatedAt: null,
    nicheId: "rakuten-deals-daily",
    stats: { bySlot: {} },
    learned: {
      winningAngles: [],
      winningPatterns: [],
      minSampleGate: 10,
      minWinViews: 200,
    },
  });
}

export async function savePlaybook(playbook) {
  await writeJson("playbook.json", { version: 2, ...playbook });
}

export async function loadWinners() {
  const data = await readJson("winners.json", { version: 2, winners: [] });
  return Array.isArray(data.winners) ? data.winners : [];
}

export async function saveWinners(winners) {
  await writeJson("winners.json", { version: 2, winners: Array.isArray(winners) ? winners : [] });
}

export async function loadAccountInsights() {
  const data = await readJson("account_insights.json", { version: 2, daily: [] });
  return Array.isArray(data.daily) ? data.daily : [];
}

export async function saveAccountInsights(daily) {
  await writeJson("account_insights.json", {
    version: 2,
    daily: Array.isArray(daily) ? daily : [],
  });
}

export async function loadPendingReplies() {
  const data = await readJson("pending_replies.json", { version: 2, items: [] });
  return Array.isArray(data.items) ? data.items : [];
}

export async function savePendingReplies(items) {
  await writeJson("pending_replies.json", {
    version: 2,
    items: Array.isArray(items) ? items : [],
  });
}
