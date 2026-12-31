import { expect, test } from "bun:test";
import type { AgentSession, ExtensionAPI, ToolDefinition } from "@earendil-works/pi-coding-agent";
import { handing } from "../tools.ts";
import { bench } from "./bench.ts";

test("R45 大工具集默认只留常用入口和检索，换事项后卸载临时能力", async () => {
  const b = await bench();
  try {
    const names = ["stop","tell_owner","save_todo","check_action","look_history","decide_code_review","guide_job",
      ...Array.from({ length: 54 }, (_, i) => "large_tool_" + i)];
    const registry = new Map<string, ToolDefinition>();
    const h = handing(() => names.map(name => ({ name, label: name, description: "工具说明".repeat(80),
      parameters: { type: "object", properties: {} } } as unknown as ToolDefinition)));
    await h.live({ registerTool(t: ToolDefinition) { registry.set(t.name, t); }, on() {} } as never as ExtensionAPI);
    let active = ["large_tool_9"];
    const session = { getActiveToolNames: () => active, setActiveToolsByName: (n: string[]) => { active = n; } } as AgentSession;
    h.begin(session, await b.turn("owner","进度怎么样"));
    expect(active).toContain("tool_search");
    expect(active).not.toContain("large_tool_9");
    expect(active.length).toBeLessThan(18);
    expect(active).toContain("stop");
    expect(registry.get("large_tool_9")?.exposure).toBe("deferred");
    active.push("large_tool_17");
    h.begin(session, await b.turn("other", "等一下"));
    expect(active).not.toContain("large_tool_17");
    expect(active).toContain("guide_job");
  } finally { b.dispose(); }
});

test("R45 已经拔掉的只读工具，旧回调不能再使用原连接", async () => {
  const b = await bench();
  try {
    let calls = 0;
    const { Type } = await import("typebox");
    b.core.plug({ id: "probe", actions: [{ name: "just_read", level: "look", description: "检查", params: Type.Object({}),
      preview: () => "检查", run: async () => { calls++; return { ok: true, text: "旧连接" }; } }] });
    const { buildTools } = await import("../tools.ts");
    const read = buildTools(b.core).find(tool => tool.name === "just_read")!;
    b.core.pull("probe");
    await b.turn("owner", "检查");
    const got = await read.execute("probe", {}, undefined, undefined, undefined as never);
    expect(calls).toBe(0);
    expect(JSON.stringify(got.content)).toContain("不可用");
  } finally { b.dispose(); }
});

test("R45 少量大参数也要按实际预算收起，仍能发现", async () => {
  const b = await bench();
  try {
    const { buildTools } = await import("../tools.ts");
    const { toolSize } = await import("../context/budget.ts");
    const registry = new Map<string, ToolDefinition>();
    const tools = [...buildTools(b.core), { name: "heavy", description: "小工具", parameters: { type: "object",
      properties: { value: { type: "string", description: "非常大的参数".repeat(2000) } } } } as unknown as ToolDefinition];
    const h = handing(() => tools);
    await h.live({ registerTool(t: ToolDefinition) { registry.set(t.name, t); }, on() {} } as never as ExtensionAPI);
    let active: string[] = [];
    h.begin({ setActiveToolsByName(n: string[]) { active = n; } } as AgentSession, await b.turn("owner", "你好"));
    expect(active).toContain("tool_search");
    expect(active).not.toContain("heavy");
    expect(toolSize(active.flatMap(name => registry.get(name) ?? []))).toBeLessThanOrEqual(5000);
  } finally { b.dispose(); }
});

test("R45 常用工具也可能有很大的参数，不能绕过预算或挤掉文件入口", async () => {
  const b = await bench();
  try {
    const names = ["stop", "check_action", "look_history", "read_file", "write_file", "decide_code_review", "tell_owner"];
    const h = handing(() => names.map(name => ({ name, label:name, description: name === "decide_code_review" ? "说明".repeat(6000) : "说明",
      parameters:{type:"object",properties:{}} } as unknown as ToolDefinition)));
    await h.live({ registerTool() {},on() {} } as unknown as ExtensionAPI);
    let active: string[] = [];
    h.begin({ setActiveToolsByName(n: string[]) { active=n; } } as AgentSession, await b.turn("other","写文件"));
    expect(active).toContain("write_file");
    expect(active).toContain("tool_search");
    expect(active).not.toContain("decide_code_review");
  } finally { b.dispose(); }
});
