// R5.3：按审议结果改结论（纯函数）。全部为构造数据。
import { expect, test } from "bun:test";
import type { PlannedDecision } from "../inbox/triageApply.ts";
import { applyDeliberation } from "./inboxDeliberationApply.ts";

const lookups = { projectExists: (id: string) => id === "demo", issueExists: (id: number) => id === 12 };
const issue: PlannedDecision = {
  conclusion: "triage_issue", refs: ["e1"], event_ids: [1], reason: "bug", purpose: "导出坏了", risk: "low", confidence: 0.8,
  issue: { title: "导出按钮没反应", body: "用户反馈", project_id: "", project_confidence: 0.3 }, memories: []
};
const reply: PlannedDecision = {
  conclusion: "reply_draft", refs: ["e2"], event_ids: [2], reason: "asks", purpose: "问发版", risk: "low", confidence: 0.9,
  draft: "可以，周五发", memories: []
};

test("keep 和审议失败都原样返回", () => {
  expect(applyDeliberation(issue, { verdict: "keep", reason: "" }, lookups)).toMatchObject({ decision: issue, changed: false });
  expect(applyDeliberation(issue, { verdict: "drop", reason: "超时", failed: true }, lookups)).toMatchObject({ decision: issue, changed: false });
});

test("revise 只动允许的字段；不存在的项目保留原值", () => {
  const out = applyDeliberation(issue, { verdict: "revise", reason: "补项目", issue: { title: "导出按钮无响应", project_id: "demo", project_confidence: 0.9 } }, lookups);
  expect(out.changed).toBe(true);
  expect(out.decision).toMatchObject({ conclusion: "triage_issue", event_ids: [1], refs: ["e1"], purpose: "导出坏了",
    issue: { title: "导出按钮无响应", body: "用户反馈", project_id: "demo", project_confidence: 0.9 } });
  const unknown = applyDeliberation(issue, { verdict: "revise", reason: "", issue: { project_id: "nope" } }, lookups);
  expect(unknown).toMatchObject({ changed: false, decision: issue });
  const draft = applyDeliberation(reply, { verdict: "revise", reason: "", draft: "可以，周五下午发", issue: { title: "不该改" } }, lookups);
  expect(draft.decision).toMatchObject({ conclusion: "reply_draft", draft: "可以，周五下午发", event_ids: [2] });
  expect(draft.decision.issue).toBeUndefined();
});

test("drop 和 already_tracked 改成 ignore；引用不合法或 issue 不存在时按 keep", () => {
  expect(applyDeliberation(issue, { verdict: "drop", reason: "只是闲聊" }, lookups).decision).toMatchObject({ conclusion: "ignore", reason: "brain_drop: 只是闲聊" });
  expect(applyDeliberation(issue, { verdict: "already_tracked", reason: "", existing_ref: "issue:12" }, lookups).decision)
    .toMatchObject({ conclusion: "ignore", reason: "brain_already_tracked: issue:12" });
  for (const ref of ["issue:99", "12", "pr:12", ""]) {
    expect(applyDeliberation(issue, { verdict: "already_tracked", reason: "", existing_ref: ref }, lookups)).toMatchObject({ changed: false, decision: issue });
  }
});

test("风险只升不降：改后的草稿含敏感词时升为高风险，原来高风险的保持", () => {
  expect(applyDeliberation(reply, { verdict: "revise", reason: "", draft: "好的，我把款转账给你" }, lookups).decision.risk).toBe("high");
  expect(applyDeliberation({ ...reply, risk: "high" }, { verdict: "revise", reason: "", draft: "好的" }, lookups).decision.risk).toBe("high");
  expect(applyDeliberation(reply, { verdict: "revise", reason: "", draft: "好的" }, lookups).decision.risk).toBe("low");
});
