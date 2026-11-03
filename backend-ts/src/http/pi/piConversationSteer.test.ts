import { afterEach, describe, expect, test } from "bun:test";
import { activePiRuns } from "./piConversationView.ts";
import { absorbLateSteers } from "./piConversationApi.piConversationTurnStreamResponse.ts";
import { steerActivePiConversation, waitForPiConversationIdle } from "./piConversationSteer.ts";

type FakeSession = {
  clearQueue(): { followUp: string[]; steering: string[] };
  pendingMessageCount: number;
  prompt(text: string): Promise<void>;
  prompts: string[];
  queue: string[];
  steer(text: string): Promise<"queued" | "handled">;
};

function fakeSession(options: { onPrompt?: (text: string) => void; steerDelay?: Promise<void> } = {}): FakeSession {
  const session: FakeSession = {
    clearQueue() {
      const steering = [...session.queue];
      session.queue = [];
      return { followUp: [], steering };
    },
    get pendingMessageCount() { return session.queue.length; },
    async prompt(text: string) {
      session.prompts.push(text);
      options.onPrompt?.(text);
    },
    prompts: [],
    queue: [],
    async steer(text: string) {
      await options.steerDelay;
      session.queue.push(text);
      return "queued";
    }
  };
  return session;
}

function register(id: string, session: FakeSession) {
  const active = {
    acceptingSteer: true,
    session: session as never,
    startedAt: "",
    steers: new Set<Promise<unknown>>(),
    text: "",
    turnID: "turn",
    updatedAt: ""
  };
  activePiRuns.set(id, active);
  return active;
}

afterEach(() => activePiRuns.clear());

describe("PI conversation live steering", () => {
  test("steers only into a live turn that still accepts messages", async () => {
    expect(await steerActivePiConversation("none", "hi")).toBe("not_running");
    const session = fakeSession();
    const active = register("c1", session);
    expect(await steerActivePiConversation("c1", "  more detail  ")).toBe("steered");
    expect(session.queue).toEqual(["more detail"]);
    active.acceptingSteer = false;
    expect(await steerActivePiConversation("c1", "too late")).toBe("not_running");
  });

  test("a turn absorbs steers still queued when its prompt resolved, then stops accepting", async () => {
    const session = fakeSession();
    const active = register("c1", session);
    session.queue.push("late follow-up");
    await absorbLateSteers("c1", session as never);
    expect(session.prompts).toEqual(["late follow-up"]);
    expect(session.pendingMessageCount).toBe(0);
    expect(active.acceptingSteer).toBe(false);
  });

  test("a steer still running input handlers is awaited and delivered in the same turn", async () => {
    let release!: () => void;
    const steerDelay = new Promise<void>((resolve) => { release = resolve; });
    const session = fakeSession({ steerDelay });
    register("c1", session);
    const steer = steerActivePiConversation("c1", "slow follow-up");
    const absorbing = absorbLateSteers("c1", session as never);
    release();
    await absorbing;
    expect(await steer).toBe("steered");
    expect(session.prompts).toEqual(["slow follow-up"]);
  });

  test("bounded rounds: steers arriving during absorption are folded once more, then refused", async () => {
    const session = fakeSession({
      onPrompt: () => {
        if (session.prompts.length < 10) session.queue.push(`again ${session.prompts.length}`);
      }
    });
    const active = register("c1", session);
    session.queue.push("first");
    await absorbLateSteers("c1", session as never);
    expect(active.acceptingSteer).toBe(false);
    expect(session.prompts.length).toBeLessThanOrEqual(4);
  });

  test("waits for a busy conversation to become idle", async () => {
    register("c1", fakeSession());
    setTimeout(() => activePiRuns.delete("c1"), 20);
    expect(await waitForPiConversationIdle("c1", { pollMs: 5, timeoutMs: 1_000 })).toBe(true);
    register("c2", fakeSession());
    expect(await waitForPiConversationIdle("c2", { pollMs: 5, timeoutMs: 20 })).toBe(false);
  });
});
