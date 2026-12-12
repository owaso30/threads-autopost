import { readFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

export const ROOT_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
export const DATA_DIR = path.join(ROOT_DIR, "data");
export const CONFIG_DIR = path.join(ROOT_DIR, "config");

export const THREADS_API = "https://graph.threads.net/v1.0";
export const OPENAI_MODEL = "gpt-5.4-mini";
export const MAX_POST_LEN = 500;

export const MAX_DAILY_POSTS = 3;
export const MIN_POST_INTERVAL_HOURS = 2.5;
export const AFFILIATE_RATIO_CAP = 0.35;
export const OWN_POSTS_MAX = 500;

export const RECENT_SIMILARITY_LIMIT = 15;
export const PREFIX_MATCH_LEN = 15;
export const JACCARD_THRESHOLD = 0.45;

export const RAKUTEN_REFERER =
  process.env.RAKUTEN_REFERER || "https://growfolio-note.com/";
export const REPLY_DELAY_SEC = Number(process.env.REPLY_DELAY_SEC || 120);
export const DRY_RUN = process.env.DRY_RUN === "true";

function resolveFromRoot(targetPath) {
  return path.isAbsolute(targetPath) ? targetPath : path.join(ROOT_DIR, targetPath);
}

/**
 * Load niche configuration JSON from NICHE_CONFIG_PATH or config/niche.json.
 */
export async function loadNicheConfig(customPath) {
  const target = customPath || process.env.NICHE_CONFIG_PATH || "config/niche.json";
  const raw = await readFile(resolveFromRoot(target), "utf8");
  return JSON.parse(raw);
}

/**
 * Load Rakuten sale calendar JSON from config/sale_calendar.json.
 */
export async function loadSaleCalendar(customPath = "config/sale_calendar.json") {
  const raw = await readFile(resolveFromRoot(customPath), "utf8");
  return JSON.parse(raw);
}
