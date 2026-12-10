import { expect, test } from "bun:test";
import { HerdrNativeApprovals } from "./herdrNativeApprovals.ts";
import type { ProviderEvent } from "../types.ts";

const body = {
  hook_event_name: "PermissionRequest", tool_name: "Bash", tool_use_id: "toolu_1", tool_input: { command: "git push origin main" },
  permission_suggestions: [{ type: "addRules", behavior: "allow", destination: "localSettings", rules: [{ toolName: "Bash", ruleContent: "git push:*" }] }]
};

function ask(gate: HerdrNativeApprovals, input: Record<string, unknown> = body) {
  const events: ProviderEvent[] = [];
  const answer = gate.request("session-1", input, (event) => events.push(event), () => ({ provider: "claude", sessionId: "session-1", turnId: "turn-1" }));
  return { answer, events, prompt: events[0]!.approvalPrompt! };
}

test("Claude's own permission prompt is offered with its rule suggestion and answered as chosen", async () => {
  const gate = new HerdrNativeApprovals();
  const { answer, events, prompt } = ask(gate);
  expect(prompt).toMatchObject({ id: "session-1:toolu_1", tool: "Bash", detail: "git push origin main" });
  expect(prompt.options).toEqual([{ id: "allow_once", kind: "allow_once" }, { id: "allow_always", kind: "allow_always", rule: "Bash(git push:*)" }, { id: "deny", kind: "deny" }]);
  expect(events[0]!.runEvent?.kind).toBe("approval_requested");
  gate.resolve(prompt.id, { decision: "approve", option: "allow_always" });
  expect(await answer).toEqual({ hookSpecificOutput: { hookEventName: "PermissionRequest", decision: { behavior: "allow", updatedPermissions: body.permission_suggestions } } });
  expect(events.at(-1)!.runEvent?.kind).toBe("approval_resolved");
  expect(gate.has(prompt.id)).toBe(false);
});

test("allow once, deny, no suggestions, and timeout", async () => {
  const gate = new HerdrNativeApprovals(20);
  const once = ask(gate);
  gate.resolve(once.prompt.id, { decision: "approve" });
  expect(((await once.answer).hookSpecificOutput as any).decision).toEqual({ behavior: "allow" });
  const plain = ask(gate, { ...body, tool_use_id: "toolu_2", permission_suggestions: undefined });
  expect(plain.prompt.options.map((option) => option.kind)).toEqual(["allow_once", "deny"]);
  gate.resolve(plain.prompt.id, { decision: "deny", option: "deny" });
  expect(((await plain.answer).hookSpecificOutput as any).decision.behavior).toBe("deny");
  const late = ask(gate, { ...body, tool_use_id: "toolu_3" });
  expect(((await late.answer).hookSpecificOutput as any).decision).toMatchObject({ behavior: "deny" });
  expect(() => gate.resolve(late.prompt.id, { decision: "approve" })).toThrow();
});
