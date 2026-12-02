import { describe, expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openDatabase, type RunnerDatabase } from "../../db/database.ts";
import { requestInboxTriageNow, transitionInboxChat } from "../../db/repositories/inbox/inboxChatSchedule.ts";
import { getInboxChat } from "../../db/repositories/inbox/inboxChats.ts";
import { listInboxChatEvents } from "../../db/repositories/inbox/inboxEvents.ts";
import { createInboxTriageRun, getInboxTriageRun } from "../../db/repositories/inbox/inboxTriageRuns.ts";
import { useDatabaseCleanup } from "../../testing/harness.ts";
import { ingestInboxEvent } from "./inboxIngest.ts";
import { createInboxScheduler, type InboxSchedulerOptions, type InboxTriageJob, type InboxTriageOutcome } from "./inboxScheduler.ts";
import type { SourceEventLine } from "./sourceEvent.ts";
import { deferred } from "../../../test-support/sharedFixtures.ts";

// 全部为构造数据。
const trackDatabase = useDatabaseCleanup();
const SOURCE = "demo-im";
const SELF = "u-self";
const BASE = Date.parse("2026-10-31T09:00:00.000Z");

/** 虚拟时钟：秒为单位。 */
function clock(start = 0) {
  let sec = start;
  return { now: () => new Date(BASE + sec * 1000), set: (value: number) => { sec = value; }, get: () => sec };
}

function iso(sec: number): string {
  return new Date(BASE + sec * 1000).toISOString();
}

function line(id: string, sec: number, chat: string, sender: string, isSelf = false): SourceEventLine {
  return {
    type: "event", id, occurred_at: iso(sec), chat: { key: chat, type: "direct", label: chat },
    thread_key: "", sender: { key: sender, name: sender }, is_self: isSelf, text: `message ${id}`,
    truncated: false, reply_target: { chat }, hints: {}, url: null
  };
}

function ingest(db: RunnerDatabase, event: SourceEventLine, nowSec: number) {
  const result = ingestInboxEvent(db, event, { source: SOURCE, selfIds: [SELF], now: new Date(BASE + nowSec * 1000), quietSec: 120, maxWaitSec: 600 });
  if (result.status !== "stored") throw new Error(`expected stored, got ${result.status}`);
  return result;
}

/** 模拟 S5 apply：把本段他人消息标 covered，截断的标 context，推进 cursor。 */
function applyJob(db: RunnerDatabase, job: InboxTriageJob): void {
  for (const id of job.pendingEventIds) db.sqlite.run("update external_events set inbox_status='covered' where id=?", [id]);
  for (const id of job.truncatedEventIds) db.sqlite.run("update external_events set inbox_status='context' where id=?", [id]);
  db.sqlite.run("update inbox_chats set cursor_event_id=? where id=?", [Math.max(...job.pendingEventIds), job.chat.id]);
}

function recorder(db: RunnerDatabase, outcome: (job: InboxTriageJob) => InboxTriageOutcome | Promise<InboxTriageOutcome> = () => ({ status: "applied" })) {
  const jobs: InboxTriageJob[] = [];
  const triage: InboxSchedulerOptions["triage"] = async (job) => {
    jobs.push(job);
    const result = await outcome(job);
    if (result.status === "applied") applyJob(db, job);
    return result;
  };
  return { jobs, triage };
}

async function withDb(run: (db: RunnerDatabase) => void | Promise<void>): Promise<void> {
  const root = await mkdtemp(join(tmpdir(), "xuanwu-bun-inbox-scheduler-"));
  const db = await openDatabase({ stateDir: join(root, "state") }).then(trackDatabase);
  try { await run(db); } finally { db.close(); await rm(root, { recursive: true, force: true }); }
}

describe("TD-1 5.2 quiet window and max_wait under a virtual clock", () => {
  test("a back-and-forth inside the quiet window becomes one segment with the self reply as context", async () => {
    await withDb(async (db) => {
      const time = clock();
      const { jobs, triage } = recorder(db);
      const scheduler = createInboxScheduler(db, { quietSec: 120, maxWaitSec: 600, triage, now: time.now });
      const a = ingest(db, line("m1", 0, "chat-a", "u-alice"), 0);
      const reply = ingest(db, line("m2", 30, "chat-a", SELF, true), 30);
      const b = ingest(db, line("m3", 60, "chat-a", "u-alice"), 60);

      time.set(179);
      expect(scheduler.tick()).toBe(0);
      expect(getInboxChat(db, a.inboxChatId)!.state).toBe("collecting");

      time.set(180);
      expect(scheduler.tick()).toBe(1);
      await scheduler.idle();
      expect(jobs).toHaveLength(1);
      expect(jobs[0]!.trigger).toBe("quiet_window");
      expect(jobs[0]!.pendingEventIds).toEqual([a.eventId, b.eventId]);
      expect(jobs[0]!.events.map((event) => [event.id, event.is_self])).toEqual([
        [a.eventId, false], [reply.eventId, true], [b.eventId, false]
      ]);
      expect(jobs[0]!.truncatedEventIds).toEqual([]);
      const chat = getInboxChat(db, a.inboxChatId)!;
      expect([chat.state, chat.due_at, chat.pending_since, chat.attempts]).toEqual(["idle", "", "", 0]);
    });
  });

  test("a conversation that never goes quiet is forced into triage at max_wait", async () => {
    await withDb(async (db) => {
      const time = clock();
      const { jobs, triage } = recorder(db);
      const scheduler = createInboxScheduler(db, { quietSec: 120, maxWaitSec: 600, triage, now: time.now });
      for (let sec = 0; sec <= 600; sec += 60) {
        time.set(sec);
        ingest(db, line(`m${sec}`, sec, "chat-a", sec % 120 === 0 ? "u-alice" : SELF, sec % 120 !== 0), sec);
        if (sec < 600) expect(scheduler.tick()).toBe(0);
      }
      expect(scheduler.tick()).toBe(1);
      await scheduler.idle();
      expect(jobs[0]!.trigger).toBe("max_wait");
      expect(jobs[0]!.pendingEventIds).toHaveLength(6);
      expect(jobs[0]!.events).toHaveLength(11);
    });
  });

  test("a message arriving during triage is stored as pending and the chat returns to collecting afterwards", async () => {
    await withDb(async (db) => {
      const time = clock();
      const gate = deferred<InboxTriageOutcome>();
      const { jobs, triage } = recorder(db, (job) => jobs.length === 1 ? gate.promise : { status: "applied" });
      const scheduler = createInboxScheduler(db, { quietSec: 120, maxWaitSec: 600, triage, now: time.now });
      const first = ingest(db, line("m1", 0, "chat-a", "u-alice"), 0);

      time.set(120);
      expect(scheduler.tick()).toBe(1);
      expect(getInboxChat(db, first.inboxChatId)!.state).toBe("triaging");

      time.set(130);
      const late = ingest(db, line("m2", 130, "chat-a", "u-alice"), 130);
      expect(late.inboxStatus).toBe("pending");
      expect(getInboxChat(db, first.inboxChatId)!.state).toBe("triaging");
      expect(scheduler.tick()).toBe(0);

      time.set(140);
      gate.resolve({ status: "applied" });
      await scheduler.idle();
      const chat = getInboxChat(db, first.inboxChatId)!;
      expect(chat.state).toBe("collecting");
      expect(chat.pending_since).toBe(iso(130));
      expect(chat.due_at).toBe(iso(250));
      expect(listInboxChatEvents(db, first.inboxChatId).map((row) => row.inbox_status)).toEqual(["covered", "pending"]);

      time.set(250);
      expect(scheduler.tick()).toBe(1);
      await scheduler.idle();
      expect(jobs[1]!.pendingEventIds).toEqual([late.eventId]);
      expect(jobs[1]!.events.map((event) => event.id)).toEqual([late.eventId]);
      expect(getInboxChat(db, first.inboxChatId)!.state).toBe("idle");
    });
  });

  test("interleaved chats: each segment holds only the claimed chat's events, cut off at the claim", async () => {
    await withDb(async (db) => {
      const time = clock(200);
      const { jobs, triage } = recorder(db);
      const scheduler = createInboxScheduler(db, { quietSec: 120, maxWaitSec: 600, triage, now: time.now });
      const first = ingest(db, line("m1", 0, "chat-a", "u-alice"), 0);
      ingest(db, line("x1", 5, "chat-b", "u-bob"), 5);
      scheduler.tick();
      await scheduler.idle();
      expect(jobs).toHaveLength(2);
      const own = jobs.find((job) => job.chat.id === first.inboxChatId)!;
      expect(own.events.every((event) => event.inbox_chat_id === first.inboxChatId)).toBe(true);
      expect(own.cutoffEventId).toBe(first.eventId);
    });
  });
});

describe("TD-1 5.3 claiming, concurrency and recovery", () => {
  test("global concurrency is capped at 2 and one chat is never triaged twice at once", async () => {
    await withDb(async (db) => {
      const time = clock();
      const gates = [deferred<InboxTriageOutcome>(), deferred<InboxTriageOutcome>(), deferred<InboxTriageOutcome>()];
      const { jobs, triage } = recorder(db, () => gates[jobs.length - 1]!.promise);
      const scheduler = createInboxScheduler(db, { quietSec: 120, maxWaitSec: 600, triage, now: time.now });
      for (const chat of ["chat-a", "chat-b", "chat-c"]) ingest(db, line(`${chat}-1`, 0, chat, `u-${chat}`), 0);
      time.set(200);
      expect(scheduler.tick()).toBe(2);
      expect(scheduler.tick()).toBe(0);
      expect(scheduler.active()).toBe(2);
      gates[0]!.resolve({ status: "applied" });
      await Bun.sleep(0);
      await Bun.sleep(0);
      expect(scheduler.tick()).toBe(1);
      gates[1]!.resolve({ status: "applied" });
      gates[2]!.resolve({ status: "applied" });
      await scheduler.idle();
      expect(new Set(jobs.map((job) => job.chat.id)).size).toBe(3);
    });
  });

  test("two schedulers on the same database: the conditional claim lets only one take a chat", async () => {
    await withDb(async (db) => {
      const time = clock();
      const left = recorder(db);
      const right = recorder(db);
      ingest(db, line("m1", 0, "chat-a", "u-alice"), 0);
      time.set(200);
      const a = createInboxScheduler(db, { quietSec: 120, maxWaitSec: 600, triage: left.triage, now: time.now });
      const b = createInboxScheduler(db, { quietSec: 120, maxWaitSec: 600, triage: right.triage, now: time.now });
      expect(a.tick() + b.tick()).toBe(1);
      await Promise.all([a.idle(), b.idle()]);
      expect(left.jobs.length + right.jobs.length).toBe(1);
    });
  });

  test("startup recovery moves leftover triaging chats back to collecting and fails their unfinished runs", async () => {
    await withDb(async (db) => {
      const time = clock();
      const stored = ingest(db, line("m1", 0, "chat-a", "u-alice"), 0);
      transitionInboxChat(db, stored.inboxChatId, "collecting", { state: "triaging" });
      const run = createInboxTriageRun(db, {
        inbox_chat_id: stored.inboxChatId, first_event_id: stored.eventId, last_event_id: stored.eventId,
        trigger: "quiet_window", prompt_version: "test"
      });
      const { jobs, triage } = recorder(db);
      const scheduler = createInboxScheduler(db, { quietSec: 120, maxWaitSec: 600, triage, now: time.now });
      time.set(200);
      expect(scheduler.tick()).toBe(0);
      expect(scheduler.recover()).toBe(1);
      expect(getInboxChat(db, stored.inboxChatId)!.state).toBe("collecting");
      expect(getInboxTriageRun(db, run.id)!.status).toBe("failed");
      expect(scheduler.tick()).toBe(1);
      await scheduler.idle();
      expect(jobs).toHaveLength(1);
    });
  });

  test("more than 40 pending messages: only the latest 40 are triaged, older ones are reported as truncated", async () => {
    await withDb(async (db) => {
      const time = clock();
      const { jobs, triage } = recorder(db);
      const ids: number[] = [];
      for (let index = 0; index < 45; index++) ids.push(ingest(db, line(`m${index}`, index, "chat-a", "u-alice"), index).eventId);
      time.set(1000);
      const scheduler = createInboxScheduler(db, { quietSec: 120, maxWaitSec: 600, triage, now: time.now });
      scheduler.tick();
      await scheduler.idle();
      expect(jobs[0]!.pendingEventIds).toEqual(ids.slice(5));
      expect(jobs[0]!.truncatedEventIds).toEqual(ids.slice(0, 5));
      expect(jobs[0]!.events[0]!.id).toBe(ids[5]);
    });
  });

  test("manual triage sets due_at to now and is reported as the manual trigger", async () => {
    await withDb(async (db) => {
      const time = clock();
      const { jobs, triage } = recorder(db);
      const scheduler = createInboxScheduler(db, { quietSec: 120, maxWaitSec: 600, triage, now: time.now });
      const stored = ingest(db, line("m1", 0, "chat-a", "u-alice"), 0);
      time.set(10);
      expect(scheduler.tick()).toBe(0);
      expect(requestInboxTriageNow(db, stored.inboxChatId, time.now())).toBe("scheduled");
      expect(scheduler.tick()).toBe(1);
      await scheduler.idle();
      expect(jobs[0]!.trigger).toBe("manual");
      expect(requestInboxTriageNow(db, stored.inboxChatId, time.now())).toBe("nothing_pending");
    });
  });
});

describe("TD-1 5.3 failures and model availability", () => {
  test("failures back off 30s then 2min and the third failure moves the chat to failed", async () => {
    await withDb(async (db) => {
      const time = clock();
      const { jobs, triage } = recorder(db, () => { throw new Error("model output invalid"); });
      const scheduler = createInboxScheduler(db, { quietSec: 120, maxWaitSec: 600, triage, now: time.now });
      const stored = ingest(db, line("m1", 0, "chat-a", "u-alice"), 0);

      time.set(600);
      expect(scheduler.tick()).toBe(1);
      await scheduler.idle();
      let chat = getInboxChat(db, stored.inboxChatId)!;
      expect([chat.state, chat.attempts, chat.due_at, chat.last_error]).toEqual(["collecting", 1, iso(630), "model output invalid"]);

      // max_wait（pending_since + 600 = 600）早已过：新消息算出的 due_at 是 600，但不能提前退避
      time.set(610);
      ingest(db, line("m2", 610, "chat-a", "u-alice"), 610);
      expect(getInboxChat(db, stored.inboxChatId)!.due_at).toBe(iso(630));

      time.set(629);
      expect(scheduler.tick()).toBe(0);
      time.set(630);
      expect(scheduler.tick()).toBe(1);
      await scheduler.idle();
      chat = getInboxChat(db, stored.inboxChatId)!;
      expect([chat.state, chat.attempts, chat.due_at]).toEqual(["collecting", 2, iso(750)]);

      time.set(750);
      expect(scheduler.tick()).toBe(1);
      await scheduler.idle();
      chat = getInboxChat(db, stored.inboxChatId)!;
      expect([chat.state, chat.attempts, chat.due_at]).toEqual(["failed", 3, iso(1350)]);
      expect(jobs).toHaveLength(3);
      time.set(1349);
      expect(scheduler.tick()).toBe(0);
      expect(listInboxChatEvents(db, stored.inboxChatId).every((row) => row.inbox_status === "pending")).toBe(true);

      // 手动立即分拣让 failed 会话重新开始
      expect(requestInboxTriageNow(db, stored.inboxChatId, time.now())).toBe("scheduled");
      expect(getInboxChat(db, stored.inboxChatId)!.attempts).toBe(0);
    });
  });

  test("a failed chat keeps retrying slowly and catches up once the model recovers", async () => {
    await withDb(async (db) => {
      const time = clock();
      let broken = true;
      const { jobs, triage } = recorder(db, () => broken ? { status: "failed", error: "no credits" } : { status: "applied" });
      const scheduler = createInboxScheduler(db, { quietSec: 120, maxWaitSec: 600, triage, now: time.now });
      const first = ingest(db, line("m1", 0, "chat-a", "u-alice"), 0);
      const run = async (sec: number) => { time.set(sec); const launched = scheduler.tick(); await scheduler.idle(); return launched; };
      for (const sec of [600, 630, 750]) expect(await run(sec)).toBe(1);

      // 新消息不会提前慢速重试
      const second = ingest(db, line("m2", 800, "chat-a", "u-alice"), 800);
      expect(getInboxChat(db, first.inboxChatId)!.due_at).toBe(iso(1350));
      expect(await run(1349)).toBe(0);

      // 仍然失败：直接回到 failed，间隔拉长到 30 分钟
      expect(await run(1350)).toBe(1);
      let chat = getInboxChat(db, first.inboxChatId)!;
      expect([chat.state, chat.attempts, chat.due_at]).toEqual(["failed", 4, iso(3150)]);

      broken = false;
      expect(await run(3150)).toBe(1);
      chat = getInboxChat(db, first.inboxChatId)!;
      expect([chat.state, chat.attempts, chat.last_error, chat.due_at]).toEqual(["idle", 0, "", ""]);
      expect(jobs.at(-1)!.pendingEventIds).toEqual([first.eventId, second.eventId]);
    });
  });

  test("a failed chat left without due_at by an older version is picked up, but only when auto triage is on", async () => {
    await withDb(async (db) => {
      const time = clock(5000);
      let auto = false;
      const { triage } = recorder(db);
      const scheduler = createInboxScheduler(db, { quietSec: 120, maxWaitSec: 600, triage, now: time.now, autoEnabled: () => auto });
      const stored = ingest(db, line("m1", 0, "chat-a", "u-alice"), 0);
      transitionInboxChat(db, stored.inboxChatId, "collecting", { state: "failed", attempts: 3, due_at: "", last_error: "no credits" });
      expect(scheduler.tick()).toBe(0);
      auto = true;
      expect(scheduler.tick()).toBe(1);
      await scheduler.idle();
      expect(getInboxChat(db, stored.inboxChatId)!.state).toBe("idle");
    });
  });

  test("failed retries only use slots left over by normal chats", async () => {
    await withDb(async (db) => {
      const time = clock(5000);
      const { jobs, triage } = recorder(db);
      const scheduler = createInboxScheduler(db, { quietSec: 120, maxWaitSec: 600, triage, now: time.now, concurrency: 1 });
      const stuck = ingest(db, line("m1", 0, "chat-a", "u-alice"), 0);
      transitionInboxChat(db, stuck.inboxChatId, "collecting", { state: "failed", attempts: 3, due_at: "" });
      const normal = ingest(db, line("m2", 4000, "chat-b", "u-bob"), 4000);
      for (let index = 0; index < 2; index++) { expect(scheduler.tick()).toBe(1); await scheduler.idle(); }
      expect(jobs.map((job) => job.chat.id)).toEqual([normal.inboxChatId, stuck.inboxChatId]);
    });
  });

  test("no model available parks due chats in waiting_model without consuming attempts", async () => {
    await withDb(async (db) => {
      const time = clock();
      let available = false;
      const { jobs, triage } = recorder(db);
      const scheduler = createInboxScheduler(db, { quietSec: 120, maxWaitSec: 600, triage, now: time.now, modelAvailable: () => available });
      const stored = ingest(db, line("m1", 0, "chat-a", "u-alice"), 0);
      time.set(120);
      expect(scheduler.tick()).toBe(0);
      let chat = getInboxChat(db, stored.inboxChatId)!;
      expect([chat.state, chat.attempts, chat.due_at]).toEqual(["waiting_model", 0, iso(180)]);

      available = true;
      time.set(150);
      expect(scheduler.tick()).toBe(0);
      time.set(180);
      expect(scheduler.tick()).toBe(1);
      await scheduler.idle();
      chat = getInboxChat(db, stored.inboxChatId)!;
      expect([chat.state, chat.attempts]).toEqual(["idle", 0]);
      expect(jobs).toHaveLength(1);
    });
  });

  test("a handler reporting model_unavailable does not count as a failure", async () => {
    await withDb(async (db) => {
      const time = clock();
      const { jobs, triage } = recorder(db, () => jobs.length === 1 ? { status: "model_unavailable", reason: "quota" } : { status: "applied" });
      const scheduler = createInboxScheduler(db, { quietSec: 120, maxWaitSec: 600, triage, now: time.now });
      const stored = ingest(db, line("m1", 0, "chat-a", "u-alice"), 0);
      time.set(120);
      scheduler.tick();
      await scheduler.idle();
      const chat = getInboxChat(db, stored.inboxChatId)!;
      expect([chat.state, chat.attempts, chat.last_error, chat.due_at]).toEqual(["waiting_model", 0, "quota", iso(180)]);
      time.set(180);
      expect(scheduler.tick()).toBe(1);
      await scheduler.idle();
      expect(getInboxChat(db, stored.inboxChatId)!.state).toBe("idle");
    });
  });

  test("stopping the scheduler during triage puts the chat back to collecting without an attempt", async () => {
    await withDb(async (db) => {
      const time = clock();
      const triage: InboxSchedulerOptions["triage"] = (_job, signal) => new Promise((_, reject) => {
        signal.addEventListener("abort", () => reject(signal.reason), { once: true });
      });
      const scheduler = createInboxScheduler(db, { quietSec: 120, maxWaitSec: 600, triage, now: time.now });
      const stored = ingest(db, line("m1", 0, "chat-a", "u-alice"), 0);
      time.set(120);
      expect(scheduler.tick()).toBe(1);
      scheduler.stop();
      await scheduler.idle();
      const chat = getInboxChat(db, stored.inboxChatId)!;
      expect([chat.state, chat.attempts]).toEqual(["collecting", 0]);
    });
  });
});

describe("自动开关与手动队列", () => {
  test("关时只领取手动请求，等待模型与重启保留请求，完成后新消息重新遵守开关", async () => {
    await withDb(async (db) => {
      const time = clock();
      const manual = ingest(db, line("m1", 0, "manual", "alice"), 0).inboxChatId;
      const other = ingest(db, line("m2", 0, "other", "bob"), 0).inboxChatId;
      let auto = false;
      let available = false;
      const states: string[] = [];
      const { jobs, triage } = recorder(db);
      const create = () => createInboxScheduler(db, { quietSec: 120, maxWaitSec: 600,
        triage, now: time.now, autoEnabled: () => auto, modelAvailable: () => available,
        onChatChanged: id => states.push(getInboxChat(db, id)!.state)
      });
      time.set(121);
      requestInboxTriageNow(db, manual, time.now());
      ingest(db, line("m3", 122, "manual", SELF, true), 122);
      const first = create();
      expect(first.tick()).toBe(0);
      expect(states).toEqual(["waiting_model"]);
      expect(getInboxChat(db, other)!.state).toBe("collecting");
      first.stop();

      const second = create();
      available = true;
      time.set(182);
      expect(second.tick()).toBe(1);
      ingest(db, line("m4", 183, "manual", "alice"), 183);
      await second.idle();
      expect(jobs.map(job => [job.chat.id, job.trigger])).toEqual([[manual, "manual"]]);
      expect(states).toEqual(["waiting_model", "collecting", "triaging", "collecting"]);
      expect(getInboxChat(db, manual)!.manual_queued).toBe(false);
      time.set(400);
      expect(second.tick()).toBe(0);
      auto = true;
      expect(second.tick()).toBe(2);
      await second.idle();
      expect(getInboxChat(db, manual)!.state).toBe("idle");
      expect(getInboxChat(db, other)!.state).toBe("idle");
    });
  });

  test("手动分拣失败会按时重试，到达上限后清除排队标记", async () => {
    await withDb(async (db) => {
      const time = clock();
      const id = ingest(db, line("m1", 0, "manual", "alice"), 0).inboxChatId;
      const { triage } = recorder(db, () => ({ status: "failed", error: "bad model output" }));
      const scheduler = createInboxScheduler(db, { quietSec: 120, maxWaitSec: 600, triage, now: time.now, autoEnabled: () => false, maxAttempts: 2 });
      requestInboxTriageNow(db, id, time.now());
      expect(scheduler.tick()).toBe(1);
      await scheduler.idle();
      ingest(db, line("m2", 10, "manual", "alice"), 10);
      time.set(29);
      expect(scheduler.tick()).toBe(0);
      time.set(30);
      expect(scheduler.tick()).toBe(1);
      await scheduler.idle();
      expect(getInboxChat(db, id)).toMatchObject({ state: "failed", manual_queued: false });
    });
  });
});
