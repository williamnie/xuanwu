import { expect, test } from "bun:test";
import { upsertInboxChat, updateInboxChatActivity } from "../../db/repositories/inbox/inboxChats.ts";
import type { HistoryRequest } from "./pluginActions.ts";
import { applyGapOutcomes, catchUpGaps, closeGap, MAX_GAPS, openGap, parseGaps, recentChatsForCatchUp } from "./pluginGaps.ts";
import { withPluginEnv } from "./sourcePluginTestSupport.ts";

const NOW = Date.parse("2026-10-31T12:00:00.000Z");
const iso = (ms: number) => new Date(ms).toISOString();
const DAY = 24 * 3600_000;

test("open / close gaps: one open interval at a time, bounded list, malformed entries dropped", () => {
  let gaps = openGap([], iso(NOW - 1000));
  expect(openGap(gaps, iso(NOW))).toBe(gaps);
  const closed = closeGap(gaps, iso(NOW));
  expect(closed).toEqual({ gaps: [{ start: iso(NOW - 1000), end: iso(NOW) }], closed: true });
  expect(closeGap(closed.gaps, iso(NOW + 1)).closed).toBe(false);
  // A clock that went backwards never yields end < start.
  expect(closeGap([{ start: iso(NOW), end: "" }], iso(NOW - 5)).gaps[0]!.end).toBe(iso(NOW));
  gaps = [];
  for (let index = 0; index < MAX_GAPS + 5; index += 1) gaps = closeGap(openGap(gaps, iso(NOW + index)), iso(NOW + index)).gaps;
  expect(gaps).toHaveLength(MAX_GAPS);
  expect(parseGaps([{ start: "nope" }, null, { start: iso(NOW), end: 5 }])).toEqual([{ start: iso(NOW), end: "" }]);
});

test("applyGapOutcomes removes caught-up gaps, counts failures, keeps gaps opened meanwhile", () => {
  const a = { start: iso(NOW - 3000), end: iso(NOW - 2000) };
  const b = { start: iso(NOW - 1000), end: iso(NOW - 500), attempts: 2 };
  const meanwhile = { start: iso(NOW), end: "" };
  expect(applyGapOutcomes([a, b, meanwhile], [{ gap: a, error: "" }, { gap: b, error: "boom" }], 3, NOW)).toEqual([
    { ...b, attempts: 3, error: "boom", abandoned: true }, meanwhile
  ]);
});

test("catch-up targets chats active in the last 7 days, newest first, at most N, threads merged", async () => {
  await withPluginEnv(async ({ db }) => {
    const chat = (key: string, at: number, thread = "") => {
      const record = upsertInboxChat(db, { source: "s", chat_key: key, thread_key: thread, chat_type: "direct", label: key, reply_target: { to: key } }, new Date(at));
      updateInboxChatActivity(db, record.id, { last_event_at: iso(at) }, new Date(at));
    };
    chat("old", NOW - 8 * DAY);
    chat("a", NOW - 3 * DAY);
    chat("b", NOW - 1 * DAY);
    chat("b", NOW - 2 * DAY, "topic");
    chat("c", NOW - 2 * DAY);
    upsertInboxChat(db, { source: "other", chat_key: "x", thread_key: "", chat_type: "direct", label: "", reply_target: null }, new Date(NOW));
    expect(recentChatsForCatchUp(db, "s", NOW).map((item) => item.chat_key)).toEqual(["b", "c", "a"]);
    expect(recentChatsForCatchUp(db, "s", NOW, { lookbackMs: 7 * DAY, maxChats: 2 }).map((item) => item.chat_key)).toEqual(["b", "c"]);
    expect(recentChatsForCatchUp(db, "s", NOW)[0]!.reply_target).toEqual({ to: "b" });

    // The window starts no earlier than the lookback; a gap entirely older than that needs no calls.
    const requests: HistoryRequest[] = [];
    const history = async (request: HistoryRequest) => {
      requests.push(request);
      return { ok: true as const, stored: 0, pending: 0, duplicates: 0, excluded: 0, invalid: 0, errors: 0 };
    };
    const longGap = { start: iso(NOW - 30 * DAY), end: iso(NOW - DAY) };
    const ancient = { start: iso(NOW - 40 * DAY), end: iso(NOW - 20 * DAY) };
    const { outcomes, report } = await catchUpGaps({ db, source: "s", gaps: [longGap, ancient], now: () => NOW, history });
    expect(outcomes).toEqual([{ gap: longGap, error: "" }, { gap: ancient, error: "" }]);
    expect(report).toMatchObject({ gaps: 2, chats: 3, calls: 3 });
    expect(requests.map((request) => [request.chat.key, request.start, request.end, request.limit])).toEqual([
      ["b", iso(NOW - 7 * DAY), iso(NOW - DAY + 60_000), 100],
      ["c", iso(NOW - 7 * DAY), iso(NOW - DAY + 60_000), 100],
      ["a", iso(NOW - 7 * DAY), iso(NOW - DAY + 60_000), 100]
    ]);
  });
});
