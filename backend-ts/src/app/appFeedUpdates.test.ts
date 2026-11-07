import { expect, test } from "bun:test";
import { EventBus } from "../events/bus.ts";
import type { AppFeedPage } from "./appContract.ts";
import { createAppFeedUpdates, eventAffectsFeed, FEED_MAX_AGE_MS, type FeedNotice } from "./appFeedUpdates.ts";

const page = (n: number): AppFeedPage => ({ contract: "app.v1", items: [], status: { waiting: n, running: 0, state_text: "已连接" } });

function harness(costMs = 0) {
  const bus = new EventBus();
  let now = 0, projections = 0;
  const updates = createAppFeedUpdates(bus, () => { projections++; now += costMs; return page(projections); }, () => now);
  return { bus, updates, projections: () => projections, advance: (ms: number) => { now += ms; } };
}

test("streaming output does not invalidate the feed; approvals and state changes do", () => {
  expect(eventAffectsFeed({ type: "issue.log", issueId: 1 })).toBe(false);
  expect(eventAffectsFeed({ type: "pi.conversation.event" })).toBe(false);
  expect(eventAffectsFeed({ type: "codex.event", method: "item/agentMessage/delta" })).toBe(false);
  expect(eventAffectsFeed({ type: "agent.event", method: "approval/requested" })).toBe(true);
  expect(eventAffectsFeed({ type: "claude.event", method: "approval/resolved" })).toBe(true);
  expect(eventAffectsFeed({ type: "issue.status_changed", issueId: 1 })).toBe(true);
  expect(eventAffectsFeed({ type: "app.feed_changed" })).toBe(true);
});

test("reads reuse the projection until a relevant change or the fallback age", () => {
  const h = harness();
  h.updates.readPage(); h.updates.readPage();
  h.bus.publish({ type: "issue.log", issueId: 1 });
  h.updates.readPage();
  expect(h.projections()).toBe(1);
  h.bus.publish({ type: "app.feed_changed" });
  h.updates.readPage();
  expect(h.projections()).toBe(2);
  // Run 视图只需要访问登记，未过期的缓存即使有变化也复用。
  h.bus.publish({ type: "app.feed_changed" });
  h.updates.readCachedPage();
  expect(h.projections()).toBe(2);
  h.advance(FEED_MAX_AGE_MS);
  h.updates.readCachedPage();
  expect(h.projections()).toBe(3);
});

test("an expensive projection spaces out the next one; heartbeats never project", async () => {
  const h = harness(300);
  const notices: FeedNotice[] = [];
  const unsubscribe = h.updates.subscribe((read, notice) => { notices.push(notice); if (notice.changed) read(); });
  h.updates.readPage();
  expect(h.projections()).toBe(1);
  h.bus.publish({ type: "app.feed_changed" });
  // 投影 300ms → 至少间隔 1200ms；窗口在此之前不得重新投影，变化保留到之后。
  await Bun.sleep(600);
  expect(h.projections()).toBe(1);
  h.advance(1200);
  await Bun.sleep(600);
  expect(h.projections()).toBe(2);
  expect(notices.filter(n => n.changed)).toHaveLength(1);
  unsubscribe();
});

test("all-event subscribers wake on logs without re-projecting the feed", async () => {
  const h = harness();
  h.updates.readPage();
  const seen: FeedNotice[] = [];
  const unsubscribe = h.updates.subscribe((read, notice) => { seen.push(notice); read(); }, { heartbeatMs: 2000, events: "all" });
  h.bus.publish({ type: "issue.log", issueId: 1 });
  await Bun.sleep(600);
  expect(seen.some(n => n.changed)).toBe(true);
  expect(h.projections()).toBe(1);
  unsubscribe();
});
