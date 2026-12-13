import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { analyzePlaybook } from "../src/pdca/analyze.js";
import {
  evaluateVerdicts,
  refreshAccountInsights,
  refreshPostInsights,
} from "../src/pdca/insights.js";

describe("PDCA insights & analyze", () => {
  const now = new Date("2026-12-12T18:00:00+09:00");

  it("excludes self-replies (organicReplies) and computes 2026 engagementScore", async () => {
    const ownPosts = [
      {
        id: "p1",
        replyIds: ["r1"],
        slot: "affiliate",
        postedAt: "2026-12-11T18:00:00+09:00", // 24h ago
      },
      {
        id: "p2",
        replyIds: [],
        slot: "engagement",
        postedAt: "2026-12-12T17:50:00+09:00", // 10m ago -> skipped (<30m)
      },
    ];

    const { posts, updatedCount } = await refreshPostInsights({
      ownPosts,
      now,
      fetchMediaInsightsFn: async () => ({
        views: 500,
        likes: 10,
        replies: 3,
        reposts: 2,
        quotes: 1,
        shares: 1,
      }),
    });

    assert.equal(updatedCount, 1);
    assert.equal(posts[0].metrics.organicReplies, 2);
    // 2*5 + 1*4 + 2*3 + 1*3 + 10*1 = 10 + 4 + 6 + 3 + 10 = 33
    assert.equal(posts[0].metrics.engagementScore, 33);
    assert.equal(posts[0].metrics.engagementRate, 0.066);
    assert.equal(posts[0].verdict, "win");
    assert.equal(posts[1].verdict, "pending");
  });

  it("evaluates pending, win, neutral, and lose verdicts per slot", () => {
    const posts = [
      { id: "pending", slot: "value", postedAt: "2026-12-12T12:00:00+09:00", metrics: { views: 500, engagementRate: 0.05 } },
      { id: "win", slot: "value", postedAt: "2026-12-11T12:00:00+09:00", metrics: { views: 400, engagementRate: 0.01 } },
      { id: "neutral", slot: "value", postedAt: "2026-12-11T12:00:00+09:00", metrics: { views: 150, engagementRate: 0.01 } },
      { id: "lose", slot: "value", postedAt: "2026-12-11T12:00:00+09:00", metrics: { views: 40, engagementRate: 0.0 } },
    ];
    evaluateVerdicts(posts, now);
    assert.equal(posts[0].verdict, "pending");
    assert.equal(posts[1].verdict, "win");
    assert.equal(posts[2].verdict, "neutral");
    assert.equal(posts[3].verdict, "lose");
  });

  it("enforces minSampleGate=10 before promoting winners to playbook/winners", () => {
    const fewPosts = Array.from({ length: 5 }, (_, i) => ({
      id: `aff-${i}`,
      slot: "affiliate",
      angle: "deal_math",
      categoryId: "daily-deal",
      topicTag: "お得情報",
      postedAt: "2026-12-10T20:00:00+09:00",
      verdict: "win",
      metrics: { views: 500, engagementRate: 0.05 },
    }));

    const blocked = analyzePlaybook({ ownPosts: fewPosts, now });
    assert.equal(blocked.playbook.stats.bySlot.affiliate.gatePassed, false);
    assert.deepEqual(blocked.playbook.learned.winningAngles, []);
    assert.deepEqual(blocked.winners, []);

    const manyPosts = Array.from({ length: 10 }, (_, i) => ({
      id: `aff-${i}`,
      slot: "affiliate",
      angle: i < 4 ? "deal_math" : "failure_avoid",
      categoryId: "daily-deal",
      topicTag: "お得情報",
      itemCode: `item:${i}`,
      itemName: `商品${i}`,
      postedAt: "2026-12-10T20:00:00+09:00",
      verdict: i < 3 ? "win" : "neutral",
      metrics: { views: i < 3 ? 600 : 180, engagementRate: 0.02 },
    }));

    const passed = analyzePlaybook({ ownPosts: manyPosts, now });
    assert.equal(passed.playbook.stats.bySlot.affiliate.gatePassed, true);
    assert.equal(passed.winners.length, 3);
    assert.equal(passed.playbook.learned.winningAngles[0].key, "deal_math");
  });

  it("upserts account insights by JST date", async () => {
    const existing = [{ date: "2026-12-12", views: 100, followers_count: 50 }];
    const { daily, todayEntry } = await refreshAccountInsights({
      accountInsights: existing,
      now,
      fetchAccountInsightsFn: async () => ({ views: 250, followers_count: 55 }),
    });
    assert.equal(daily.length, 1);
    assert.equal(todayEntry.views, 250);
    assert.equal(todayEntry.followers_count, 55);
  });
});
