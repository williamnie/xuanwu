import { expect, test } from "bun:test";
import { autonomyFixture } from "../pi/piInboxAutonomy.testFixture.ts";
import { createAppPlan, planMobileMessage } from "../../app/appPlans.ts";
import { projectAppFeed } from "../../app/feedProjection.ts";
import { getActionProposal } from "../../db/repositories/pi/actionProposals.ts";
import { createIssueRun } from "../../db/repositories/issueRuns.ts";
import { createHumanReviewRequest } from "../../domain/review/humanReview.ts";
import { followupAppDelivery } from "./appFollowup.ts";
import { decideAppCard } from "./appDecisions.ts";
const setup = autonomyFixture("mobile-plan-");
test("clarify project, produce high-risk plan, explicit start, same card through acceptance and separate deployment plan", async () => {
  const f = await setup();
  f.db.sqlite.run("update projects set provider='codex'");
  expect(
    await planMobileMessage(
      { ...f.context, planModel: async () => ({ output: { kind: "question", question: "哪个项目？" } }) },
      "让 codex 修导出按钮",
    ),
  ).toBe("哪个项目？");
  expect(f.db.sqlite.query("select * from app_plans").all()).toHaveLength(0);
  await planMobileMessage(
    {
      ...f.context,
      planModel: async (input) => {
        expect(input.userPrompt).toContain("让 codex 修导出按钮");
        return {
          output: {
            kind: "plan",
            title: "修导出按钮",
            body: "修复导出并加回归测试",
            project_id: "demo-project",
            provider: "codex",
            acceptance: "导出成功，回归通过",
          },
        };
      },
    },
    "Demo 项目",
  );
  const card = () => {
    const item = projectAppFeed(f.db).page.items.find((i) => i.type === "card");
    if (!item || item.type !== "card") throw Error("card missing");
    return item.card;
  };
  const initial = card();
  expect(initial).toMatchObject({ risk: "high", kind: "decide", primary: { label: "开始" } });
  expect(initial.facts?.map((f) => f.label)).toEqual(["项目", "做什么", "验收", "谁来做"]);
  await expect(
    decideAppCard(f.context, initial.id, { decision: "approve_always", expected_updated_at: initial.updated_at }),
  ).rejects.toThrow();
  await decideAppCard(f.context, initial.id, { decision: "approve", expected_updated_at: initial.updated_at });
  expect(card()).toMatchObject({ id: initial.id, kind: "running" });
  const proposal = getActionProposal(f.db, initial.subject_ref.id)!;
  const issueID = proposal.actions[0]!.result!.id as number;
  expect(
    f.db.sqlite.query<{ status: string }, [number]>("select status from issues where id=?").get(issueID)?.status,
  ).toBe("todo");
  const run = createIssueRun(f.db, issueID);
  f.db.sqlite.run("update issue_runs set status='succeeded',ended_at=? where id=?", [new Date().toISOString(), run.id]);
  f.db.sqlite.run("update issues set status='needs_user' where id=?", [issueID]);
  createHumanReviewRequest(f.db, issueID, { kind: "acceptance", question: "接受这个修复？" });
  const review = card();
  expect(review).toMatchObject({ id: initial.id, review_kind: "acceptance", followup_available: true });
  const deploy = await followupAppDelivery(f.context, review.id, review.updated_at);
  expect(deploy.actions[0]).toMatchObject({ risk: "high", requires_approval: true });
  expect(deploy.status).toBe("proposed");
  expect(f.db.sqlite.query("select * from app_followups").all()).toHaveLength(1);
  expect(f.db.sqlite.query("select * from issues").all()).toHaveLength(1);
  await expect(followupAppDelivery(f.context, review.id, review.updated_at)).rejects.toThrow();
});
test("plans reject unknown project/provider and do not broaden existing execution permissions", async () => {
  const f = await setup();
  expect(() =>
    createAppPlan(f.context, { title: "x", body: "x", acceptance: "x", provider: "codex", project_id: "unknown" }),
  ).toThrow();
  expect(() =>
    createAppPlan(f.context, {
      title: "x",
      body: "x",
      acceptance: "x",
      provider: "unsafe" as "codex",
      project_id: "demo-project",
    }),
  ).toThrow();
  expect(f.db.sqlite.query("select * from app_plans").all()).toHaveLength(0);
});
