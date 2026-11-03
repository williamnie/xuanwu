import { describe, expect, test } from "bun:test";
import { createImConversationCoordinator } from "./imConversationCoordinator.ts";

describe("generic IM conversation coordinator", () => {
  test("orders ack, preparation, one PI run and one reply", async () => {
    const calls: string[] = [];
    const coordinator = createImConversationCoordinator<{ id: string }, string, { text: string }>({
      acknowledge: async () => { calls.push("ack"); },
      alreadyHandled: () => false,
      dedupeKey: (input) => input.id,
      policy: () => "",
      prepare: () => { calls.push("prepare"); return "scope"; },
      reply: async () => { calls.push("reply"); return { reason: "sent", replied: true }; },
      run: async () => { calls.push("run"); return { text: "done" }; },
      text: (run) => run.text
    });
    expect(await coordinator.handle({ id: "m1" })).toEqual({ reason: "sent", replied: true });
    expect(calls).toEqual(["ack", "prepare", "run", "reply"]);
  });

  test("fails closed on policy, durable replay and concurrent replay", async () => {
    let release!: () => void;
    const wait = new Promise<void>((resolve) => { release = resolve; });
    const coordinator = createImConversationCoordinator<{ id: string; policy?: string; replay?: boolean }, null, { text: string }>({
      acknowledge: async () => undefined,
      alreadyHandled: (input) => input.replay === true,
      dedupeKey: (input) => input.id,
      policy: (input) => input.policy ?? "",
      prepare: () => null,
      reply: async () => ({ reason: "sent", replied: true }),
      run: async () => { await wait; return { text: "done" }; },
      text: (run) => run.text
    });
    expect(await coordinator.handle({ id: "blocked", policy: "ignored" })).toEqual({ reason: "ignored", replied: false });
    expect(await coordinator.handle({ id: "replay", replay: true })).toEqual({ reason: "duplicate_reply", replied: false });
    const first = coordinator.handle({ id: "same" });
    expect(await coordinator.handle({ id: "same" })).toEqual({ reason: "duplicate_reply_in_flight", replied: false });
    release();
    expect(await first).toEqual({ reason: "sent", replied: true });
  });

  test("merges messages that arrive during a turn into one next turn with one reply", async () => {
    const turns: Array<{ id: string; merged: string[] }> = [];
    const replies: Array<{ id: string; merged: string[] }> = [];
    let releaseFirst!: () => void;
    const firstTurn = new Promise<void>((resolve) => { releaseFirst = resolve; });
    const coordinator = laneCoordinator({
      reply: async (input, _run, merged) => {
        replies.push({ id: input.id, merged: merged.map((item) => item.id) });
        return { reason: "sent", replied: true };
      },
      run: async (input, _prepared, merged) => {
        turns.push({ id: input.id, merged: merged.map((item) => item.id) });
        if (input.id === "m1") await firstTurn;
        return { text: `done ${input.id}` };
      }
    });
    const first = coordinator.handle({ chat: "c1", id: "m1" });
    await tick();
    const second = coordinator.handle({ chat: "c1", id: "m2" });
    const third = coordinator.handle({ chat: "c1", id: "m3" });
    await tick();
    releaseFirst();
    expect(await first).toEqual({ reason: "sent", replied: true });
    expect(await second).toEqual({ reason: "merged_into_turn", replied: true });
    expect(await third).toEqual({ reason: "sent", replied: true });
    expect(turns).toEqual([{ id: "m1", merged: [] }, { id: "m3", merged: ["m2"] }]);
    expect(replies).toEqual([{ id: "m1", merged: [] }, { id: "m3", merged: ["m2"] }]);
  });

  test("steers a mid-turn message into the live turn instead of starting another turn", async () => {
    const turns: string[] = [];
    const steered: string[] = [];
    const replies: Array<{ id: string; merged: string[] }> = [];
    let releaseFirst!: () => void;
    const firstTurn = new Promise<void>((resolve) => { releaseFirst = resolve; });
    const coordinator = laneCoordinator({
      reply: async (input, _run, merged) => {
        replies.push({ id: input.id, merged: merged.map((item) => item.id) });
        return { reason: "sent", replied: true };
      },
      run: async (input) => {
        turns.push(input.id);
        await firstTurn;
        return { text: "done" };
      },
      steer: async (input) => { steered.push(input.id); return true; }
    });
    const first = coordinator.handle({ chat: "c1", id: "m1" });
    await tick();
    const second = coordinator.handle({ chat: "c1", id: "m2" });
    await tick();
    releaseFirst();
    expect(await first).toEqual({ reason: "sent", replied: true });
    expect(await second).toEqual({ reason: "merged_into_turn", replied: true });
    expect(turns).toEqual(["m1"]);
    expect(steered).toEqual(["m2"]);
    expect(replies).toEqual([{ id: "m1", merged: ["m2"] }]);
  });

  test("a steer the live turn declines runs in the next turn, even when declined after the turn ended", async () => {
    const turns: string[] = [];
    let releaseFirst!: () => void;
    const firstTurn = new Promise<void>((resolve) => { releaseFirst = resolve; });
    let declineSteer!: () => void;
    const steerDecision = new Promise<boolean>((resolve) => { declineSteer = () => resolve(false); });
    const coordinator = laneCoordinator({
      run: async (input) => {
        turns.push(input.id);
        if (input.id === "m1") await firstTurn;
        return { text: "done" };
      },
      steer: () => steerDecision
    });
    const first = coordinator.handle({ chat: "c1", id: "m1" });
    await tick();
    const second = coordinator.handle({ chat: "c1", id: "m2" });
    await tick();
    releaseFirst();
    await tick();
    declineSteer();
    expect(await first).toEqual({ reason: "sent", replied: true });
    expect(await second).toEqual({ reason: "sent", replied: true });
    expect(turns).toEqual(["m1", "m2"]);
  });

  test("different conversations do not block each other", async () => {
    const order: string[] = [];
    let releaseFirst!: () => void;
    const firstTurn = new Promise<void>((resolve) => { releaseFirst = resolve; });
    const coordinator = laneCoordinator({
      run: async (input) => {
        order.push(`start:${input.id}`);
        if (input.id === "a1") await firstTurn;
        order.push(`end:${input.id}`);
        return { text: "done" };
      }
    });
    const first = coordinator.handle({ chat: "a", id: "a1" });
    await tick();
    expect(await coordinator.handle({ chat: "b", id: "b1" })).toEqual({ reason: "sent", replied: true });
    releaseFirst();
    await first;
    expect(order).toEqual(["start:a1", "start:b1", "end:b1", "end:a1"]);
  });

  test("a merge window folds a quick burst into the first turn", async () => {
    const turns: Array<{ id: string; merged: string[] }> = [];
    const coordinator = laneCoordinator({
      mergeWindowMs: 20,
      run: async (input, _prepared, merged) => {
        turns.push({ id: input.id, merged: merged.map((item) => item.id) });
        return { text: "done" };
      }
    });
    const results = await Promise.all([
      coordinator.handle({ chat: "c1", id: "m1" }),
      coordinator.handle({ chat: "c1", id: "m2" }),
      coordinator.handle({ chat: "c1", id: "m3" })
    ]);
    expect(turns).toEqual([{ id: "m3", merged: ["m1", "m2"] }]);
    expect(results.map((item) => item.reason)).toEqual(["merged_into_turn", "merged_into_turn", "sent"]);
  });
});

type LaneInput = { chat: string; id: string };

function laneCoordinator(overrides: {
  mergeWindowMs?: number;
  reply?: (input: LaneInput, run: { text: string }, merged: LaneInput[]) => Promise<{ reason: string; replied: boolean }>;
  run: (input: LaneInput, prepared: string, merged: LaneInput[]) => Promise<{ text: string }>;
  steer?: (input: LaneInput, prepared: string) => Promise<boolean>;
}) {
  return createImConversationCoordinator<LaneInput, string, { text: string }>({
    acknowledge: async () => undefined,
    alreadyHandled: () => false,
    dedupeKey: (input) => input.id,
    laneKey: (_input, prepared) => prepared,
    mergeWindowMs: overrides.mergeWindowMs,
    policy: () => "",
    prepare: (input) => input.chat,
    reply: overrides.reply ?? (async () => ({ reason: "sent", replied: true })),
    run: overrides.run,
    steer: overrides.steer,
    text: (run) => run.text
  });
}

function tick(): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, 0));
}
