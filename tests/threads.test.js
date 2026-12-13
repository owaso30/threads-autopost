import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  fetchAccountInsights,
  fetchMediaInsights,
  publishCarouselPost,
  publishReply,
  waitForContainerFinished,
} from "../src/clients/threads.js";

const creds = { accessToken: "secret-token", userId: "user-1" };
const noSleep = async () => {};

describe("threads API v1.0", () => {
  it("polls container status from IN_PROGRESS to FINISHED and fails on ERROR", async () => {
    let polls = 0;
    const okFetch = async () => {
      polls += 1;
      return {
        ok: true,
        status: 200,
        json: async () => ({ status: polls === 1 ? "IN_PROGRESS" : "FINISHED" }),
      };
    };
    const res = await waitForContainerFinished("c1", {
      ...creds,
      fetchFn: okFetch,
      sleepFn: noSleep,
    });
    assert.equal(res.status, "FINISHED");
    assert.equal(polls, 2);

    const errFetch = async () => ({
      ok: true,
      status: 200,
      json: async () => ({ status: "ERROR", error_message: "bad image" }),
    });
    await assert.rejects(
      () => waitForContainerFinished("c2", { ...creds, fetchFn: errFetch, sleepFn: noSleep }),
      /コンテナ処理失敗 \(ERROR\)/
    );
  });

  it("publishes 3-image CAROUSEL post cleanly", async () => {
    let seq = 0;
    const mockFetch = async (url, init = {}) => {
      if (init.method === "HEAD") {
        return { ok: true, status: 200, headers: new Map([["content-type", "image/png"]]) };
      }
      if (init.method === "POST" && url.endsWith("/threads")) {
        seq += 1;
        return { ok: true, status: 200, json: async () => ({ id: `container-${seq}` }) };
      }
      if (init.method === "GET" && url.includes("fields=status")) {
        return { ok: true, status: 200, json: async () => ({ status: "FINISHED" }) };
      }
      if (init.method === "POST" && url.endsWith("/threads_publish")) {
        return { ok: true, status: 200, json: async () => ({ id: "pub-carousel-1" }) };
      }
      throw new Error(`Unexpected fetch: ${init.method} ${url}`);
    };

    const result = await publishCarouselPost({
      ...creds,
      text: "テスト投稿",
      topicTag: "お得情報",
      imageUrls: [
        "https://example.com/1.png",
        "https://example.com/2.png",
        "https://example.com/3.png",
      ],
      fetchFn: mockFetch,
      sleepFn: noSleep,
    });
    assert.equal(result.id, "pub-carousel-1");
    assert.equal(result.mediaTypeUsed, "CAROUSEL");
    assert.equal(result.publishedImageCount, 3);
  });

  it("falls back to single IMAGE when only 1 image is valid, and TEXT when 0", async () => {
    const oneValidFetch = async (url, init = {}) => {
      if (init.method === "HEAD") {
        const ok = url.includes("good.png");
        return {
          ok,
          status: ok ? 200 : 404,
          headers: new Map([["content-type", ok ? "image/png" : "text/html"]]),
        };
      }
      if (init.method === "POST" && url.endsWith("/threads")) {
        return { ok: true, status: 200, json: async () => ({ id: "c-single" }) };
      }
      if (init.method === "GET") {
        return { ok: true, status: 200, json: async () => ({ status: "FINISHED" }) };
      }
      return { ok: true, status: 200, json: async () => ({ id: "pub-single" }) };
    };

    const singleRes = await publishCarouselPost({
      ...creds,
      text: "1枚フォールバック",
      imageUrls: ["https://example.com/good.png", "https://example.com/bad.png"],
      fetchFn: oneValidFetch,
      sleepFn: noSleep,
    });
    assert.equal(singleRes.mediaTypeUsed, "IMAGE");
    assert.equal(singleRes.publishedImageCount, 1);

    const zeroRes = await publishCarouselPost({
      ...creds,
      text: "テキストフォールバック",
      imageUrls: ["https://example.com/bad.png"],
      fetchFn: oneValidFetch,
      sleepFn: noSleep,
    });
    assert.equal(zeroRes.mediaTypeUsed, "TEXT");
    assert.equal(zeroRes.publishedImageCount, 0);
  });

  it("publishes delayed reply and fetches media/account insights", async () => {
    let sleptMs = 0;
    const replyFetch = async (url, init = {}) => {
      if (init.method === "POST" && url.endsWith("/threads")) {
        assert.match(init.body, /reply_to_id=parent-1/);
        return { ok: true, status: 200, json: async () => ({ id: "c-reply" }) };
      }
      if (init.method === "GET") {
        return { ok: true, status: 200, json: async () => ({ status: "FINISHED" }) };
      }
      return { ok: true, status: 200, json: async () => ({ id: "pub-reply" }) };
    };

    const replyRes = await publishReply({
      ...creds,
      text: "リプライ本文",
      replyToId: "parent-1",
      delaySec: 5,
      fetchFn: replyFetch,
      sleepFn: async (ms) => {
        sleptMs += ms;
      },
    });
    assert.equal(replyRes.id, "pub-reply");
    assert.equal(sleptMs, 5000);

    const mediaInsights = await fetchMediaInsights("m1", {
      ...creds,
      fetchFn: async () => ({
        ok: true,
        status: 200,
        json: async () => ({
          data: [
            { name: "views", values: [{ value: 350 }] },
            { name: "likes", values: [{ value: 12 }] },
          ],
        }),
      }),
    });
    assert.deepEqual(mediaInsights, {
      views: 350,
      likes: 12,
      replies: 0,
      reposts: 0,
      quotes: 0,
      shares: 0,
    });
    assert.equal("clicks" in mediaInsights, false);

    let accCalls = 0;
    const accInsights = await fetchAccountInsights({
      ...creds,
      fetchFn: async (url) => {
        accCalls += 1;
        if (accCalls === 1) {
          assert.match(url, /clicks/);
          return { ok: false, status: 400, json: async () => ({ error: { message: "unsupported" } }) };
        }
        assert.doesNotMatch(url, /clicks/);
        return {
          ok: true,
          status: 200,
          json: async () => ({
            data: [{ name: "followers_count", total_value: { value: 420 } }],
          }),
        };
      },
    });
    assert.equal(accCalls, 2);
    assert.equal(accInsights.followers_count, 420);
  });
});
