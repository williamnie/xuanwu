import { expect, test } from "bun:test";
import type { CompletionCard } from "../../domain/acceptance/completionCard.ts";
import { issueExecutionContext } from "../../domain/work/issueExecutionAuthority.ts";
import { continuationPrompt } from "../../runner/piAcceptanceApplication.prompts.ts";
import type { Issue } from "../../db/repositories/issues.ts";
import { acceptancePrompt } from "./issueAcceptance.ts";

// #1051–#1097 批次：17 次人工确认中 PI 每次都读代码查清了事实，却因 Issue 写着「不一致就停」而转给人。
test("PI acceptance owns Issue/code drift and only escalates when continuing would change something real", () => {
  const prompt = acceptancePrompt({ final_message: "stopped" } as CompletionCard, "zh-CN");
  expect(prompt).toContain("## Deviation authority");
  expect(prompt).toContain("PI is the decision-maker for it unless the impact test requires a human");
  expect(prompt).toContain("you own that deviation: read the code yourself, apply the impact test");
  expect(prompt).toContain("the lack of a human decision is not by itself a reason for needs_user");
  expect(prompt).toContain("if you cannot name such a change, do not choose needs_user");
  expect(prompt).toContain("list every remaining gap in that one follow_up_prompt");
  expect(prompt).toContain("never present it as one");
});

test("executor context carries drift, baseline, and PI-decision rules independent of the Issue body", () => {
  const context = issueExecutionContext(42);
  expect(context).toContain("## Deviation authority");
  expect(context).toContain("record failures of whole-suite tests");
  expect(context).toContain("A deviation decision from PI in a continuation satisfies any stop-and-confirm clause");
  expect(context).toContain("PI reads it first and may decide it without the user");
  expect(context.length).toBeLessThan(2_600);
});

test("continuation tells the executor that PI's deviation decision resolves stop-and-confirm clauses", () => {
  const issue = { id: 7, title: "示例", description: "发现不一致就停下确认" } as Issue;
  const prompt = continuationPrompt(issue, {
    confidence: "high", decision: "continue_same_session", evidence_refs: [], follow_up_prompt: "PI 决定：按实际位置实现",
    progress: { evidence_refs: [], made_progress: false, summary: "" }, rationale: "偏差不改变行为", unmet_requirements: []
  }, null);
  expect(prompt).toContain("即满足 Issue 里「发现不一致就停下确认」类条款");
  expect(prompt).toContain("PI 决定：按实际位置实现");
});
