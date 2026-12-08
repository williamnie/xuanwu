import { expect, test } from "bun:test";
import { useTestDatabase } from "../../testing/harness.ts";
import { createActionProposal, approveActionProposal, rejectActionProposal } from "../../db/repositories/pi/actionProposals.ts";
import { scoreInboxSelfStart } from "./inboxSelfStart.ts";
import { readSelfStartCalibration } from "./inboxSelfStartCalibration.ts";

const open = useTestDatabase("inbox-self-start-");

test("rule fallback, model blend and high-risk cap use the same score contract", async () => {
  const db = await open();
  const base = { type: "issue.create", source: "demo", chatId: 1, risk: "low", texts: ["合并并部署 DEV"], precedentCount: 3 };
  expect(scoreInboxSelfStart(db, base)).toMatchObject({ score: 95, rule_score: 95, source: "rule" });
  expect(scoreInboxSelfStart(db, { ...base, model: { score: 76, reason: "目标已确认" } }))
    .toMatchObject({ score: 89, model_score: 76, source: "blend" });
  expect(scoreInboxSelfStart(db, { ...base, texts: ["修复登录页面"] })).toMatchObject({ score: 80, source: "rule" });
  expect(scoreInboxSelfStart(db, { ...base, risk: "high", model: { score: 100, reason: "有把握" } }))
    .toMatchObject({ score: 25, source: "rule" });
});

test("confidence proposals require ten high-scored unchanged human approvals", async () => {
  const db = await open();
  const add = (index: number, actor = "operator", edited = false) => {
    const proposal = createActionProposal(db, {
      id: `self-start-${index}`, origin: "inbox", skill_run_id: "self-start-fixture", source_item_ids: ["inbox_chat:1"], summary: "Deploy",
      actions: [{ type: "issue.create", payload: { title: "Deploy", source: "demo", inbox_chat_id: 1,
        self_start_edited: edited, self_start: { action_type: "issue.create", score: 85, reason: "dev", source: "rule" } } }]
    });
    if (actor === "inbox_self_reply") rejectActionProposal(db, proposal.id, actor, "user_replied");
    else approveActionProposal(db, proposal.id, actor);
    db.sqlite.run("update pi_action_proposals set updated_at=? where id=?",
      [new Date(Date.parse("2026-12-09T00:00:00Z") + index * 1000).toISOString(), proposal.id]);
  };
  for (let index = 0; index < 9; index++) add(index);
  add(9, "inbox_autonomy");
  expect(readSelfStartCalibration(db, "demo", 1, "issue.create")).toMatchObject({ eligible: false, approved_rate: 1 });
  expect(readSelfStartCalibration(db, "demo", 1, "issue.create", 3).eligible).toBe(true);
  add(10);
  expect(readSelfStartCalibration(db, "demo", 1, "issue.create")).toMatchObject({ eligible: true, approved_rate: 1 });
  add(11, "inbox_self_reply");
  expect(readSelfStartCalibration(db, "demo", 1, "issue.create", 3).eligible).toBe(true);
  add(12, "operator", true);
  const revised = readSelfStartCalibration(db, "demo", 1, "issue.create");
  expect(revised).toMatchObject({ eligible: false, approved_rate: 0.9 });
  expect(revised.outcomes[0]).toBe("edited");
});
