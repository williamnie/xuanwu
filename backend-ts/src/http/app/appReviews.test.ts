import { expect, test } from "bun:test";
import { createIssueRun } from "../../db/repositories/issueRuns.ts";
import { createIssue } from "../../db/repositories/issueCreate.ts";
import { getIssue } from "../../db/repositories/issues.ts";
import { createHumanReviewRequest, readIssueDecisionProjection } from "../../domain/review/humanReview.ts";
import { projectAppFeed } from "../../app/feedProjection.ts";
import { checkAppContract } from "../../app/appContract.ts";
import { autonomyFixture } from "../pi/piInboxAutonomy.testFixture.ts";

const setup = autonomyFixture("mobile-review-");
for (const kind of ["acceptance", "decision", "risk_acceptance"] as const) {
  test(`mobile ${kind} actions match desktop and reject requires written feedback`, async () => {
    const f = await setup();
    const issue = createIssue(f.db, { project_id: "demo-project", title: "审核请求", status: "needs_user" });
    const run = createIssueRun(f.db, issue.id);
    f.db.sqlite.run("update issue_runs set status='succeeded', ended_at=?, provider_session_id='review-fixture' where id=?", [new Date().toISOString(), run.id]);
    createHumanReviewRequest(f.db, issue.id, { kind, question: "是否继续？" });
    const page = projectAppFeed(f.db).page;
    expect(checkAppContract("app.feed_page.v1", page)).toEqual([]);
    const item = page.items.find(item => item.type === "card" && item.card.review_kind === kind);
    if (!item || item.type !== "card") throw new Error("missing review");
    expect([item.card.primary?.decision, ...item.card.secondary.map(action => action.decision)]).toEqual(
      kind === "acceptance" ? ["approve", "request_changes"]
        : kind === "decision" ? ["approve", "request_changes", "reject"] : ["approve", "reject"]
    );
    const call = (decision: string, extra = {}) => f.call(`/api/app/cards/${encodeURIComponent(item.id)}/decision`, {
      method: "POST", json: { decision, expected_updated_at: item.card.updated_at, ...extra }
    });
    expect((await call("snooze")).status).toBe(400);
    expect((await call("approve_always")).status).toBe(400);
    for (const reason of ["handled", "ignore", "todo"]) expect((await call("reject", { reason })).status).toBe(400);
    expect((await call("reject", { instruction: "   " })).status).toBe(400);
    expect((await call("reject", { instruction: "x".repeat(4001) })).status).toBe(400);
    if (kind === "acceptance") expect((await call("reject", { instruction: "不接受这个结果" })).status).toBe(400);
    if (kind === "risk_acceptance") expect((await call("request_changes", { instruction: "修改授权" })).status).toBe(400);
    expect(getIssue(f.db, issue.id)?.status).toBe("needs_user");
    expect(readIssueDecisionProjection(f.db, issue.id).request?.status).toBe("open");
    const result = await call(kind === "acceptance" ? "approve" : "reject", { instruction: "  缺少验证证据，请先补齐  ", reason: "ignore" });
    expect(result.body).toEqual({ ok: true });
    expect(result.status).toBe(200);
    const comments = f.db.sqlite.query<{ payload: string }, [number]>(
      "select payload from issue_events where issue_id=? and type='issue.comment'"
    ).all(issue.id).map(row => JSON.parse(row.payload));
    expect(comments).toContainEqual(expect.objectContaining({ body: "缺少验证证据，请先补齐" }));
    expect(JSON.stringify(comments)).not.toContain('"body":"ignore"');
  });
}

test("mobile request_changes uses human review to continue the same provider session", async () => {
  const f=await setup();
  const issue=createIssue(f.db,{project_id:"demo-project",title:"验收返工",status:"needs_user"});
  const run=createIssueRun(f.db,issue.id);
  f.db.sqlite.run("update issue_runs set provider='codex',status='succeeded',ended_at=?,provider_session_id='original-session' where id=?",[new Date().toISOString(),run.id]);
  createHumanReviewRequest(f.db,issue.id,{kind:"acceptance",question:"接受？"});
  const item=projectAppFeed(f.db).page.items.find(i=>i.type==="card"&&i.card.review_kind==="acceptance");
  if(!item||item.type!=="card")throw Error("review missing");
  const calls:Array<{sessionId:string;prompt?:string}>=[];
  const {decideAppCard}=await import("./appDecisions.ts");
  await decideAppCard({...f.context,providers:{codex:{id:"codex",capabilities:["resume_session"],run:async()=>{throw Error("must not start fresh session");},sendSessionMessage:async input=>{calls.push(input);return {provider:"codex",sessionId:input.sessionId,provider_session_id:input.sessionId,turn_id:"revision-turn"};}}}},item.id,{decision:"request_changes",expected_updated_at:item.card.updated_at,instruction:"补上负数测试"});
  expect(calls).toHaveLength(1);expect(calls[0]?.sessionId).toBe("original-session");expect(calls[0]?.prompt).toContain("补上负数测试");
  expect(getIssue(f.db,issue.id)?.status).toBe("in_progress");
  expect(f.db.sqlite.query("select * from issue_runs where issue_id=?").all(issue.id)).toHaveLength(2);
});
