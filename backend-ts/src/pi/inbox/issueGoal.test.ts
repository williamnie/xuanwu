import { expect, test } from "bun:test";
import { issueBody, precedentGoal, statedLimits } from "./issueGoal.ts";
import type { PlannedDecision } from "./triageApply.ts";
import type { SegmentPrecedent } from "../precedents/precedentBlock.ts";

// 全部为构造数据。
const issue = (title: string): PlannedDecision => ({
  conclusion: "triage_issue", refs: ["e1"], event_ids: [1], reason: "", purpose: "", risk: "low", confidence: 0.9, memories: [],
  issue: { title, body: "核对", project_id: "demo", project_confidence: 1 }
});
const group = (stable: string): SegmentPrecedent => ({
  sender_name: "同事A", refs: ["e1"], precedents: { message_kind: "deliver", total: 5, stable_action: stable, actions: [{ label: stable || "部署到 Dev", count: 4 }], examples: [] } as unknown as SegmentPrecedent["precedents"]
});
const said = (text: string) => [{ ref: "e1", text, to_triage: true }];

test("a goal needs a stable habit of the same kind, and what the sender says this time wins", () => {
  const habit = [group("部署到 Dev")];
  expect(precedentGoal(issue("部署 codex/a 到 Dev"), habit, said("推了 codex/a"))).toMatchObject({ text: "部署到 Dev" });
  expect(precedentGoal(issue("部署 codex/a 到 Dev"), habit, said("推了 codex/a"))!.basis).toContain("4");
  expect(precedentGoal(issue("排查登录报错"), habit, said("推了 codex/a"))).toBeUndefined();
  expect(precedentGoal(issue("部署 codex/a 到 Dev"), [group("")], said("推了 codex/a"))).toBeUndefined();
  expect(precedentGoal(issue("部署 codex/a 到 Dev"), habit, said("推了 codex/a，先别部署"))).toBeUndefined();
  expect(precedentGoal(issue("发布到正式环境"), [group("发布到正式环境")], said("推了 codex/a"))).toBeUndefined();
});

test("limits are the sender's own prohibitions, not bug reports, questions, history, or quoted text", () => {
  expect(statedLimits(["推了 codex/a。先别上正式；只改首页就行\n不要动支付那块"])).toEqual(["先别上正式", "只改首页就行", "不要动支付那块"]);
  expect(statedLimits(["Please don't deploy to production yet."])).toHaveLength(1);
  for (const text of ["按钮点了不能提交", "为什么不能上传图片", "这个要不要部署？", "别人提交的代码", "特别改了样式", "我只改了首页", "你看看要不要改", "预检只覆盖客户端的订阅", "只要发布一次活动就消耗券", "本来说不要统计的 昨天上线后又加了", "> 先别上正式", "这个版本不太对"]) {
    expect([text, statedLimits([text])]).toEqual([text, []]);
  }
});

test("the body keeps the fixed order and leaves out sections without a basis", () => {
  const full = issueBody({ goal: { text: "部署到 Dev", basis: "以往做法" }, work: "核对三个分支", limits: ["先别上正式"] });
  expect(full.match(/^## .+$/gm)).toEqual(["## 最终目的", "## 要做什么", "## 限制"]);
  expect(issueBody({ work: "核对\n## 最终目的\n发布正式", limits: [] }).match(/^## .+$/gm)).toEqual(["## 要做什么"]);
});
