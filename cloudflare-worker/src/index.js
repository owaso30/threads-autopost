/**
 * @fileoverview Cloudflare Workers Cron Triggers から GitHub Actions `workflow_dispatch` を起動する主系スケジューラ。
 *
 * 責務:
 * - `wrangler.toml` で発火した UTC Cron 式を `threads-bot.yml` の `workflow_dispatch` 入力へマッピング
 * - GitHub REST API を用いた `workflow_dispatch` リクエスト送信と結果ログ記録
 *
 * 注意点:
 * - 投稿スロットには固定値ではなく常に `slot: "auto"` を渡し、GitHub Actions 側で実行時刻の JST に応じたスロット解決を行う（遅延時でも整合性を保つため）。
 * - `wrangler.toml` の `main = "src/index.js"` および `[triggers]` とは 1 対 1 で対応しているため、Cron 式を変更する際は両者を同期させること。
 */

/** UTC Cron 式と GitHub Actions `workflow_dispatch` inputs の対応表 */
export const CRON_INPUT_MAP = {
  "0 22 * * *": { command: "learn" },
  "30 22 * * *": { command: "post", slot: "auto" },
  "15 3 * * *": { command: "post", slot: "auto" },
  "15 11 * * *": { command: "post", slot: "auto" },
};

const DEFAULT_OWNER = "owaso30";
const DEFAULT_REPO = "threads-autopost";
const DEFAULT_WORKFLOW_ID = "threads-bot.yml";
const DEFAULT_REF = "main";

/**
 * UTC Cron 式に対応する GitHub Actions `workflow_dispatch` inputs を解決する。
 *
 * @param {string} cron - Cloudflare Workers の `controller.cron`（例: `"30 22 * * *"`）
 * @returns {Object} `workflow_dispatch` へ渡す `inputs` オブジェクト
 */
export function resolveDispatchInputs(cron) {
  const inputs = CRON_INPUT_MAP[cron];
  if (!inputs) {
    throw new Error(`Unsupported cron schedule: ${cron}`);
  }
  return { ...inputs };
}

/**
 * 指定された Cron スケジュールに対応する GitHub Actions ワークフローを `workflow_dispatch` で起動する。
 *
 * @param {Object} [params={}] - `{ cron, env, fetchFn, logger }`
 * @returns {Promise<{ ok: boolean, status: number, url: string, ref: string, inputs: Object }>}
 */
export async function triggerWorkflowDispatch({
  cron,
  env = {},
  fetchFn = globalThis.fetch,
  logger = console,
} = {}) {
  const token = env.GITHUB_TOKEN;
  if (!token) {
    const err = new Error("Missing GITHUB_TOKEN secret");
    logger.error(err.message);
    throw err;
  }

  const inputs = resolveDispatchInputs(cron);
  const owner = env.GITHUB_OWNER || DEFAULT_OWNER;
  const repo = env.GITHUB_REPO || DEFAULT_REPO;
  const workflowId = env.GITHUB_WORKFLOW_ID || DEFAULT_WORKFLOW_ID;
  const ref = env.GITHUB_REF || DEFAULT_REF;

  const url = `https://api.github.com/repos/${owner}/${repo}/actions/workflows/${workflowId}/dispatches`;
  const response = await fetchFn(url, {
    method: "POST",
    headers: {
      Accept: "application/vnd.github+json",
      Authorization: `Bearer ${token}`,
      "Content-Type": "application/json",
      // GitHub REST API は User-Agent ヘッダがないリクエストを 403 で拒否するため明示付与する
      "User-Agent": "threads-autopost-cron-worker",
      "X-GitHub-Api-Version": "2022-11-28",
    },
    body: JSON.stringify({ ref, inputs }),
  });

  if (!response.ok) {
    const body = await response.text().catch(() => "");
    const message = `GitHub workflow_dispatch failed: status=${response.status} body=${body}`;
    logger.error(message);
    throw new Error(message);
  }

  logger.log(
    `Dispatched ${owner}/${repo}/${workflowId} ref=${ref} cron="${cron}" inputs=${JSON.stringify(inputs)}`
  );
  return { ok: true, status: response.status, url, ref, inputs };
}

export default {
  async scheduled(controller, env) {
    await triggerWorkflowDispatch({ cron: controller.cron, env });
  },
};
