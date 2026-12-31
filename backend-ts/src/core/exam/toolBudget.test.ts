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
