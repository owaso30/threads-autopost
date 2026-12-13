import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  resolveDispatchInputs,
  triggerWorkflowDispatch,
} from "../cloudflare-worker/src/index.js";

describe("cloudflare worker cron trigger", () => {
  it("maps UTC cron expressions to workflow_dispatch inputs", () => {
    assert.deepEqual(resolveDispatchInputs("0 22 * * *"), { command: "learn" });
    assert.deepEqual(resolveDispatchInputs("30 22 * * *"), {
      command: "post",
      slot: "auto",
    });
    assert.deepEqual(resolveDispatchInputs("15 3 * * *"), {
      command: "post",
      slot: "auto",
    });
    assert.deepEqual(resolveDispatchInputs("15 11 * * *"), {
      command: "post",
      slot: "auto",
    });
    assert.throws(() => resolveDispatchInputs("0 0 * * *"), /Unsupported cron/);
  });

  it("dispatches workflow_dispatch with default repo and ref", async () => {
    const calls = [];
    const logs = [];
    const fetchFn = async (url, init) => {
      calls.push({ url, init });
      return new Response(null, { status: 204 });
    };
    const logger = {
      log: (msg) => logs.push(msg),
      error: (msg) => logs.push(msg),
    };

    const res = await triggerWorkflowDispatch({
      cron: "30 22 * * *",
      env: { GITHUB_TOKEN: "test-token" },
      fetchFn,
      logger,
    });

    assert.equal(res.ok, true);
    assert.equal(res.status, 204);
    assert.equal(calls.length, 1);
    assert.equal(
      calls[0].url,
      "https://api.github.com/repos/owaso30/threads-autopost/actions/workflows/threads-bot.yml/dispatches"
    );
    assert.equal(calls[0].init.method, "POST");
    assert.equal(calls[0].init.headers.Authorization, "Bearer test-token");
    assert.deepEqual(JSON.parse(calls[0].init.body), {
      ref: "main",
      inputs: { command: "post", slot: "auto" },
    });
    assert.equal(logs.length, 1);
    assert.match(logs[0], /Dispatched owaso30\/threads-autopost\/threads-bot\.yml/);
  });

  it("supports env overrides for owner, repo, workflow, and ref", async () => {
    const calls = [];
    const fetchFn = async (url, init) => {
      calls.push({ url, init });
      return new Response(null, { status: 204 });
    };

    await triggerWorkflowDispatch({
      cron: "0 22 * * *",
      env: {
        GITHUB_TOKEN: "test-token",
        GITHUB_OWNER: "custom-owner",
        GITHUB_REPO: "custom-repo",
        GITHUB_WORKFLOW_ID: "custom.yml",
        GITHUB_REF: "develop",
      },
      fetchFn,
      logger: { log: () => {}, error: () => {} },
    });

    assert.equal(
      calls[0].url,
      "https://api.github.com/repos/custom-owner/custom-repo/actions/workflows/custom.yml/dispatches"
    );
    assert.deepEqual(JSON.parse(calls[0].init.body), {
      ref: "develop",
      inputs: { command: "learn" },
    });
  });

  it("logs error and throws when GITHUB_TOKEN is missing", async () => {
    const errors = [];
    await assert.rejects(
      () =>
        triggerWorkflowDispatch({
          cron: "0 22 * * *",
          env: {},
          fetchFn: async () => {
            throw new Error("should not fetch");
          },
          logger: { log: () => {}, error: (msg) => errors.push(msg) },
        }),
      /Missing GITHUB_TOKEN/
    );
    assert.equal(errors.length, 1);
    assert.match(errors[0], /Missing GITHUB_TOKEN/);
  });

  it("logs status and response body when GitHub API returns an error", async () => {
    const errors = [];
    const fetchFn = async () =>
      new Response(JSON.stringify({ message: "Bad credentials" }), {
        status: 401,
      });

    await assert.rejects(
      () =>
        triggerWorkflowDispatch({
          cron: "15 3 * * *",
          env: { GITHUB_TOKEN: "bad-token" },
          fetchFn,
          logger: { log: () => {}, error: (msg) => errors.push(msg) },
        }),
      /status=401/
    );
    assert.equal(errors.length, 1);
    assert.match(errors[0], /status=401/);
    assert.match(errors[0], /Bad credentials/);
  });
});
