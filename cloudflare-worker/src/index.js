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
 * Resolve GitHub Actions workflow_dispatch inputs from a UTC cron expression.
 */
export function resolveDispatchInputs(cron) {
  const inputs = CRON_INPUT_MAP[cron];
  if (!inputs) {
    throw new Error(`Unsupported cron schedule: ${cron}`);
  }
  return { ...inputs };
}

/**
 * Trigger GitHub Actions workflow_dispatch for the given cron schedule.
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
