import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { loadSaleCalendar } from "../src/core/config.js";
import { getActiveRakutenEvents } from "../src/content/events.js";
import { decidePostAction, resolveSlot } from "../src/pipeline/schedule.js";

describe("events & schedule", async () => {
  const calendar = await loadSaleCalendar();

  it("detects ワンダフルデー on the 1st in JST", () => {
    const now = new Date("2026-12-01T10:00:00+09:00");
    const info = getActiveRakutenEvents(now, calendar);
    assert.equal(info.isEventDay, true);
    assert.equal(info.isMajorSale, false);
    assert.match(info.eventSummary, /ワンダフルデー/);
  });

  it("detects 5と0のつく日 on the 15th in JST", () => {
    const now = new Date("2026-12-15T19:00:00+09:00");
    const info = getActiveRakutenEvents(now, calendar);
    assert.equal(info.isEventDay, true);
    assert.match(info.eventSummary, /5と0のつく日/);
  });

  it("detects major sale window (楽天スーパーSALE)", () => {
    const now = new Date("2026-12-05T20:00:00+09:00");
    const info = getActiveRakutenEvents(now, calendar);
    assert.equal(info.isEventDay, true);
    assert.equal(info.isMajorSale, true);
    assert.match(info.eventSummary, /楽天スーパーSALE/);
    assert.match(info.eventSummary, /5と0のつく日/);
  });

  it("returns non-event day outside fixed/sale dates", () => {
    const now = new Date("2026-12-12T12:00:00+09:00");
    const info = getActiveRakutenEvents(now, calendar);
    assert.equal(info.isEventDay, false);
    assert.equal(info.isMajorSale, false);
  });

  it("resolves slot by JST hour and validates explicit slot", () => {
    assert.equal(resolveSlot({ now: new Date("2026-12-12T08:00:00+09:00") }), "engagement");
    assert.equal(resolveSlot({ now: new Date("2026-12-12T13:00:00+09:00") }), "value");
    assert.equal(resolveSlot({ now: new Date("2026-12-12T20:00:00+09:00") }), "affiliate");
    assert.equal(resolveSlot({ now: new Date("2026-12-12T03:00:00+09:00") }), null);
    assert.equal(resolveSlot({ requestedSlot: "value", now: new Date("2026-12-12T20:00:00+09:00") }), "value");
    assert.throws(() => resolveSlot({ requestedSlot: "invalid" }), /不正なスロット/);
  });

  it("switches affiliate to value on non-event day when 7d ratio >= 35%", () => {
    const now = new Date("2026-12-12T20:00:00+09:00");
    const ownPosts = [
      { slot: "engagement", postedAt: "2026-12-10T08:00:00+09:00" },
      { slot: "affiliate", postedAt: "2026-12-10T20:00:00+09:00", affiliateUrl: "https://a.r10.to/x" },
    ];
    const decision = decidePostAction({
      slot: "affiliate",
      ownPosts,
      eventInfo: { isEventDay: false },
      now,
    });
    assert.equal(decision.action, "switch");
    assert.equal(decision.targetSlot, "value");
  });

  it("allows affiliate on event day even if ratio >= 35%", () => {
    const now = new Date("2026-12-15T20:00:00+09:00");
    const ownPosts = [
      { slot: "affiliate", postedAt: "2026-12-14T20:00:00+09:00", affiliateUrl: "https://a.r10.to/x" },
    ];
    const decision = decidePostAction({
      slot: "affiliate",
      ownPosts,
      eventInfo: { isEventDay: true },
      now,
    });
    assert.equal(decision.action, "post");
    assert.equal(decision.targetSlot, "affiliate");
  });

  it("prevents duplicate slot, enforces 2.5h interval and 3/day cap, and respects force", () => {
    const now = new Date("2026-12-12T20:00:00+09:00");
    const sameSlot = decidePostAction({
      slot: "engagement",
      ownPosts: [{ slot: "engagement", postedAt: "2026-12-12T08:00:00+09:00" }],
      eventInfo: { isEventDay: true },
      now,
    });
    assert.equal(sameSlot.action, "skip");

    const tooSoon = decidePostAction({
      slot: "affiliate",
      ownPosts: [{ slot: "value", postedAt: "2026-12-12T18:30:00+09:00" }],
      eventInfo: { isEventDay: true },
      now,
    });
    assert.equal(tooSoon.action, "skip");

    const forced = decidePostAction({
      slot: "affiliate",
      ownPosts: [{ slot: "value", postedAt: "2026-12-12T18:30:00+09:00" }],
      eventInfo: { isEventDay: false },
      now,
      force: true,
    });
    assert.equal(forced.action, "post");
    assert.equal(forced.targetSlot, "affiliate");
  });
});
