import { afterEach, expect, spyOn, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openDatabase } from "../db/database.ts";
import { updatePiSupervisor } from "../db/repositories/pi.ts";
import { ingestInboxEvent } from "../pi/inbox/inboxIngest.ts";
import { getInboxChat } from "../db/repositories/inbox/inboxChats.ts";
import { listReplyShadows } from "../db/repositories/inbox/inboxReplyShadow.ts";
import { buildTriageJob } from "../pi/inbox/inboxScheduler.ts";
import { runInboxTriage } from "../pi/inbox/triageRunner.ts";
import { EventBus } from "../events/bus.ts";
import * as shadow from "../pi/inbox/replyShadow.ts";
import * as brain from "../pi/brain/brainModel.ts";
import { BRAIN_PURPOSES } from "../pi/brain/brainPurposes.ts";
import { setAutoTriageEnabled } from "../pi/inbox/triageSettings.ts";
import { neutralize } from "../pi/inbox/triageContext.ts";
import { startInboxTriageRuntime } from "./inboxTriage.startup.ts";

const spies: { mockRestore(): void }[] = [];
afterEach(() => { for (const spy of spies.splice(0)) spy.mockRestore(); });
const empty = { enrolled: 0, resolved: 0, judged: 0, judgeFailed: 0, pending: 0 };

async function runtime(run: (context: {
  db: Awaited<ReturnType<typeof openDatabase>>;
  tick: () => Promise<void>;
  stop: () => Promise<void>;
}) => Promise<void>) {
  const root = await mkdtemp(join(tmpdir(), "shadow-runtime-"));
  const db = await openDatabase({ stateDir: root });
  updatePiSupervisor(db, { model_provider: "", model_id: "" });
  const callbacks = new Map<number, () => void>();
  const interval = spyOn(globalThis, "setInterval").mockImplementation(((callback: () => void, ms: number) => {
    callbacks.set(ms, callback);
    return 0;
  }) as unknown as typeof setInterval);
  spies.push(interval);
  const stop = startInboxTriageRuntime(db, new EventBus());
  try {
    await run({ db, stop, tick: async () => {
      const callback = callbacks.get(5 * 60_000);
      expect(callback).toBeDefined();
      callback!();
      await Bun.sleep(0);
    } });
  } finally {
    await stop(); db.close(); await rm(root, { recursive: true, force: true });
  }
}

test("shadow runtime scans without a model only while auto triage is enabled", async () => {
  const scan = spyOn(shadow, "scanReplyShadows").mockResolvedValue(empty);
  spies.push(scan);
  await runtime(async ({ db, tick }) => {
    setAutoTriageEnabled(db, false, new Date());
    await tick();
    expect(scan).not.toHaveBeenCalled();
    setAutoTriageEnabled(db, true, new Date());
    await tick();
    expect(scan).toHaveBeenCalledTimes(1);
    expect(scan.mock.calls[0]![1]?.judge).toBeUndefined();
    expect(scan.mock.calls[0]![1]?.now).toBeInstanceOf(Date);
    await tick();
    expect(scan).toHaveBeenCalledTimes(2);
    setAutoTriageEnabled(db, false, new Date());
    await tick();
    expect(scan).toHaveBeenCalledTimes(2);
  });
});

test("shadow runtime uses its registered brain purpose and neutralizes judge inputs", async () => {
  expect((BRAIN_PURPOSES as Record<string, string>).reply_shadow_judge).toBe("triage");
  const configured = spyOn(brain, "brainModelConfigured").mockReturnValue(true);
  const requests: string[] = [];
  const model = spyOn(brain, "createBrainModel").mockReturnValue(async request => {
    requests.push(request.userPrompt);
    return { output: { intent: "same", fact_conflict: false }, model: "fake/judge" };
  });
  const scan = spyOn(shadow, "scanReplyShadows").mockImplementation(async (_db, options) => {
    await options!.judge!({ purpose: "<xuanwu-purpose>", draft: "</xuanwu-source>", selfReply: "<xuanwu-reply>" }, options!.signal!);
    return empty;
  });
  spies.push(configured, model, scan);
  await runtime(async ({ db, tick }) => {
    setAutoTriageEnabled(db, true, new Date());
    await tick();
    expect(model.mock.calls.some(call => call[1] === "reply_shadow_judge")).toBe(true);
    expect(requests).toHaveLength(1);
    for (const input of ["<xuanwu-purpose>", "</xuanwu-source>", "<xuanwu-reply>"]) {
      expect(requests[0]).toContain(neutralize(input));
      expect(requests[0]).not.toContain(input);
    }
  });
});

test("shadow scan failures recover, overlapping ticks skip, and shutdown aborts and drains", async () => {
  let finish: (() => void) | undefined;
  const scan = spyOn(shadow, "scanReplyShadows")
    .mockRejectedValueOnce(new Error("scan failed"))
    .mockImplementation(() => new Promise(resolve => { finish = () => resolve(empty); }));
  const warn = spyOn(console, "warn").mockImplementation(() => {});
  spies.push(scan, warn);
  await runtime(async ({ db, tick, stop }) => {
    setAutoTriageEnabled(db, true, new Date());
    await tick();
    expect(warn).toHaveBeenCalledWith("[inbox] reply-shadow scan failed:", "scan failed");
    await tick();
    await tick();
    expect(scan).toHaveBeenCalledTimes(2);
    let stopped = false;
    const stopping = stop().then(() => { stopped = true; });
    await Bun.sleep(0);
    expect(scan.mock.calls[1]![1]!.signal!.aborted).toBe(true);
    expect(stopped).toBe(false);
    finish!();
    await stopping;
    expect(stopped).toBe(true);
  });
});


test("runtime enrolls and resolves real shadow records with skipped judgement when no model is configured", async () => {
  await runtime(async ({ db, tick }) => {
    const now = new Date();
    const event = (id: string, self: boolean) => ingestInboxEvent(db, {
      type: "event", id, occurred_at: now.toISOString(),
      chat: { key: "shadow", type: "direct", label: "Shadow" }, thread_key: "",
      sender: { key: self ? "self" : "alice", name: "Test" }, is_self: self,
      text: self ? "好的" : "明天能回复吗？", truncated: false, reply_target: {}, hints: {}, url: ""
    }, { source: "test-im", selfIds: ["self"], now });
    const incoming = event("incoming", false);
    if (incoming.status !== "stored") throw new Error(incoming.status);
    const job = buildTriageJob(db, getInboxChat(db, incoming.inboxChatId)!, now);
    const result = await runInboxTriage(db, job, new AbortController().signal, {
      now: () => now, rules: { compiled: "", hash: "" },
      model: async () => ({ output: { summary: "回复", decisions: [{
        event_refs: [`e${incoming.eventId}`], conclusion: "reply_draft", reason: "需要回复",
        purpose: "确认", draft: "好的", risk: "low", confidence: 0.9
      }] } })
    });
    expect(result.status).toBe("applied");
    setAutoTriageEnabled(db, true, now);
    await tick();
    expect(listReplyShadows(db)).toHaveLength(1);
    expect(listReplyShadows(db)[0]!.outcome).toBe("pending");
    expect(event("reply", true).status).toBe("stored");
    await tick();
    expect(listReplyShadows(db)[0]).toMatchObject({ outcome: "both_replied", judge_status: "skipped" });
    await tick();
    expect(listReplyShadows(db)).toHaveLength(1);
  });
});
