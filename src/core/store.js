/**
 * @fileoverview `data/` 配下のランタイム状態 JSON（version: 2 スキーマ）の読み書きを担当する永続化層。
 *
 * 責務:
 * - `own_posts.json` / `playbook.json` / `winners.json` / `account_insights.json` / `pending_replies.json` の安全な入出力
 * - ファイル未存在時のデフォルトスキーマ（v2）フォールバック
 * - 肥大化防止のための上限件数（`OWN_POSTS_MAX`）適用
 *
 * 注意点:
 * - `data/` の既存ファイルは本番の投稿実績・学習データを含むため、`version: 2` スキーマ互換を常に維持する。
 */

import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { DATA_DIR, OWN_POSTS_MAX } from "./config.js";

function dataPath(name) {
  return path.join(DATA_DIR, name);
}

async function readJson(name, fallback) {
  try {
    const raw = await readFile(dataPath(name), "utf8");
    return JSON.parse(raw);
  } catch (err) {
    // 初回実行やテスト環境でファイルが存在しない場合のみフォールバックを返す（JSON破損等は上位へ伝播）
    if (err && err.code === "ENOENT" && fallback !== undefined) {
      return fallback;
    }
    throw err;
  }
}

async function writeJson(name, value) {
  await mkdir(DATA_DIR, { recursive: true });
  await writeFile(dataPath(name), `${JSON.stringify(value, null, 2)}\n`, "utf8");
}

/**
 * 投稿履歴（`data/own_posts.json`）を読み込む。
 *
 * @returns {Promise<Array<Object>>} 新しい順に並んだ投稿レコード配列
 */
export async function loadOwnPosts() {
  const data = await readJson("own_posts.json", { version: 2, posts: [] });
  return Array.isArray(data.posts) ? data.posts : [];
}

/**
 * 投稿履歴（`data/own_posts.json`）を最大 `OWN_POSTS_MAX` 件に制限して保存する。
 *
 * @param {Array<Object>} posts - 保存する投稿レコード配列
 * @returns {Promise<void>}
 */
export async function saveOwnPosts(posts) {
  const capped = Array.isArray(posts) ? posts.slice(0, OWN_POSTS_MAX) : [];
  await writeJson("own_posts.json", { version: 2, posts: capped });
}

/**
 * PDCA プレイブック（`data/playbook.json`）を読み込む。
 *
 * @returns {Promise<Object>} プレイブック状態オブジェクト
 */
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

/**
 * PDCA プレイブック（`data/playbook.json`）を保存する。
 *
 * @param {Object} playbook - 分析結果を含むプレイブックオブジェクト
 * @returns {Promise<void>}
 */
export async function savePlaybook(playbook) {
  await writeJson("playbook.json", { version: 2, ...playbook });
}

/**
 * 勝ち投稿一覧（`data/winners.json`）を保存する。
 *
 * @param {Array<Object>} winners - サンプルゲートを通過した勝ち投稿リスト
 * @returns {Promise<void>}
 */
export async function saveWinners(winners) {
  await writeJson("winners.json", {
    version: 2,
    winners: Array.isArray(winners) ? winners : [],
  });
}

/**
 * 日次アカウントインサイト（`data/account_insights.json`）を読み込む。
 *
 * @returns {Promise<Array<Object>>} 日別インサイト配列
 */
export async function loadAccountInsights() {
  const data = await readJson("account_insights.json", { version: 2, daily: [] });
  return Array.isArray(data.daily) ? data.daily : [];
}

/**
 * 日次アカウントインサイト（`data/account_insights.json`）を保存する。
 *
 * @param {Array<Object>} daily - 日別インサイト配列
 * @returns {Promise<void>}
 */
export async function saveAccountInsights(daily) {
  await writeJson("account_insights.json", {
    version: 2,
    daily: Array.isArray(daily) ? daily : [],
  });
}

/**
 * 未送信リプライの再送キュー（`data/pending_replies.json`）を読み込む。
 *
 * @returns {Promise<Array<Object>>} 待機中リプライアイテム配列
 */
export async function loadPendingReplies() {
  const data = await readJson("pending_replies.json", { version: 2, items: [] });
  return Array.isArray(data.items) ? data.items : [];
}

/**
 * 未送信リプライの再送キュー（`data/pending_replies.json`）を保存する。
 *
 * @param {Array<Object>} items - 残存リプライアイテム配列
 * @returns {Promise<void>}
 */
export async function savePendingReplies(items) {
  await writeJson("pending_replies.json", {
    version: 2,
    items: Array.isArray(items) ? items : [],
  });
}
