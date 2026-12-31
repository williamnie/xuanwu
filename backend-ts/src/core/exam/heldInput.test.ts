import { test, expect } from "bun:test";
import { bench } from "./bench.ts";
import { stateOf } from "../web/state.ts";
import { hold } from "../context/held.ts";
import { handing } from "../tools.ts";
import type { AgentSession, ExtensionAPI, ToolDefinition } from "@earendil-works/pi-coding-agent";

test("R44 装不下的信保留原始时刻、状态可读、不能误算忙碌或在全停后重试", async () => {
  const b = await bench();
  try {
    const { core } = b;
    // bench.turn 会自动标为已读。此处模拟模型尚未接收输入的时刻。
    const id = core.inbox.put({ who: "owner", body: "请看这份长信", channel: "手机", name: "主人" })!;
    core.inbox.take([id]);
    hold(core, [id], core.options.brain);
    expect(core.inbox.unfinished()).toBe(0);
    expect(core.inbox.ownerUnread()).toBe(true);
    const state = stateOf(core, { real: true, asks: [], bare: false, browsers: [], skew: 0, forwarding: false,
      problem: null, devices: [], plugins: [], pages: [], spokeIn: null });
    expect(state.contextStatus?.state).toBe("idle");
    expect(state.heldInputCount).toBe(1);
    await core.stop(["all"], "全停");
    expect(core.store.get("select state from inbox where id=?", id)?.state).toBe("done");
    expect(core.loop.retryHeld()).toBe(0);
  } finally { b.dispose(); }
});

test("R45 大目录主人回合仍直接看见原卡复核入口", async () => {
  const b = await bench();
  try {
    const tools = ["recheck_issue_review", ...Array.from({length: 60},(_,i) => "plugin" + i)];
    const h = handing(() => tools.map(name => ({ name } as ToolDefinition)));
    await h.live({ registerTool() {}, on() {} } as unknown as ExtensionAPI);
    let active: string[] = [];
    h.begin({ setActiveToolsByName(list: string[]) { active = list; } } as AgentSession, await b.turn("owner","再看看 46"));
    expect(active).toContain("recheck_issue_review");
  } finally { b.dispose(); }
});
