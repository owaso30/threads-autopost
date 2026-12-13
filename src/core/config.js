/**
 * @fileoverview アプリケーション全体の設定定数・環境変数・JSON設定ファイル（niche.json / sale_calendar.json）の読み込みを担当する。
 *
 * 責務:
 * - リポジトリルートと主要ディレクトリ（data/）の絶対パス解決
 * - 投稿文字数・日次上限・最短投稿間隔・70:30 アフィリ比率上限・類似度判定閾値の定義
 * - 実行時環境変数（REFERER / REPLY_DELAY_SEC / DRY_RUN / NICHE_CONFIG_PATH）の解決
 * - ジャンル設定・楽天セールカレンダーの非同期ロード
 *
 * 注意点:
 * - 本モジュールは `src/core/` 配下に配置されているため、リポジトリルートは2階層上（`../..`）になる。
 * - API キー等のシークレットはログ出力や定数ハードコードを行わず、利用側で都度 `process.env` から参照する。
 */

import { readFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

/** リポジトリルートディレクトリ（`src/core/config.js` から2階層上） */
export const ROOT_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");

/** ランタイム状態 JSON（投稿履歴・インサイト・プレイブック等）の格納先 */
export const DATA_DIR = path.join(ROOT_DIR, "data");

/** Threads Graph API v1.0 ベース URL */
export const THREADS_API = "https://graph.threads.net/v1.0";

/** 下書き生成に使用する OpenAI モデル */
export const OPENAI_MODEL = "gpt-5.4-mini";

/** Threads API 仕様上の1投稿あたり最大文字数 */
export const MAX_POST_LEN = 500;

/** 1日（JST）あたりの最大投稿数（朝 engagement / 昼 value / 夜 affiliate） */
export const MAX_DAILY_POSTS = 3;

/** 連続投稿によるスパム判定・露出低下を防ぐための最低投稿間隔（時間） */
export const MIN_POST_INTERVAL_HOURS = 2.5;

/** 非イベント日にアフィリエイト投稿を抑制する直近7日間のアフィリ比率上限（70:30運用） */
export const AFFILIATE_RATIO_CAP = 0.35;

/** `data/own_posts.json` に保持する最大投稿件数 */
export const OWN_POSTS_MAX = 500;

/** 重複・酷似投稿チェック時に比較対象とする直近投稿数 */
export const RECENT_SIMILARITY_LIMIT = 15;

/** 冒頭フレーズ完全一致で重複とみなす文字数 */
export const PREFIX_MATCH_LEN = 15;

/** 2-gram Jaccard 類似度の上限（これ以上は表現が近すぎるためリジェクト） */
export const JACCARD_THRESHOLD = 0.45;

/** 楽天 API リクエスト時に必要な Referer（アプリ登録ドメインと一致させる） */
export const RAKUTEN_REFERER =
  process.env.RAKUTEN_REFERER || "https://growfolio-note.com/";

/** アフィリエイト親投稿の公開後、楽天リンク付き自己リプライを投稿するまでの待機秒数 */
export const REPLY_DELAY_SEC = Number(process.env.REPLY_DELAY_SEC || 120);

/** `true` の場合は Threads への公開・Git へのカード push を行わない */
export const DRY_RUN = process.env.DRY_RUN === "true";

function resolveFromRoot(targetPath) {
  return path.isAbsolute(targetPath) ? targetPath : path.join(ROOT_DIR, targetPath);
}

/**
 * ジャンル設定 JSON（`NICHE_CONFIG_PATH` または `config/niche.json`）を読み込む。
 *
 * @param {string} [customPath] - テスト・差し替え用の任意パス（相対パスはリポジトリルート基準）
 * @returns {Promise<Object>} パース済みのジャンル設定オブジェクト
 */
export async function loadNicheConfig(customPath) {
  const target = customPath || process.env.NICHE_CONFIG_PATH || "config/niche.json";
  const raw = await readFile(resolveFromRoot(target), "utf8");
  return JSON.parse(raw);
}

/**
 * 楽天セールカレンダー JSON（`config/sale_calendar.json`）を読み込む。
 *
 * @param {string} [customPath="config/sale_calendar.json"] - 読み込み対象パス
 * @returns {Promise<Object>} パース済みのセールカレンダーオブジェクト
 */
export async function loadSaleCalendar(customPath = "config/sale_calendar.json") {
  const raw = await readFile(resolveFromRoot(customPath), "utf8");
  return JSON.parse(raw);
}
