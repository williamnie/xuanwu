import { expect, test } from "bun:test";
import { listIssues } from "../../db/repositories/issues.ts";
import { runInboxProposalAutonomy } from "./piInboxAutonomyExecution.ts";
import { autonomyFixture } from "./piInboxAutonomy.testFixture.ts";

const setup = autonomyFixture("issue-source-text-");
for (const automatic of [false, true]) {
  test(`${automatic ? "自动放权" : "手动批准"}建 issue 带引用原文，位于附件之前，重试不重复`, async () => {
    const f = await setup();
    f.db.sqlite.run("update external_events set attachments_json=? where id=?", [
      JSON.stringify([{ kind: "file", name: "截图.txt", remote_ref: "fixture", local_ref: "" }]), f.ids.a2!
    ]);
    const proposal = f.inboxProposal({ type: "issue.create", event: "a2" });
    if (automatic) {
      expect((await runInboxProposalAutonomy(f.context, proposal.id)).status).toBe("auto_executed");
    } else {
      expect((await f.call(`/api/pi/action-proposals/${proposal.id}/approve`, { method: "POST", json: {} })).status).toBe(200);
    }
    const issues = listIssues(f.db, { projectId: "demo-project" });
    expect(issues).toHaveLength(1);
    const description = issues[0]!.description;
    expect(description).toContain("用户反馈\n\n## 原文");
    expect(description).toContain("**u-alice-name** · 2026-10-31 09:00\n> 顺便记个 bug：导出按钮没反应");
    expect(description).not.toContain("明早九点提醒我交周报");
    expect(description.indexOf("## 附件")).toBeGreaterThan(description.indexOf("## 原文"));
    expect((await f.call(`/api/pi/action-proposals/${proposal.id}/approve`, { method: "POST", json: {} })).status).toBe(200);
    const retried = listIssues(f.db, { projectId: "demo-project" });
    expect(retried).toHaveLength(1);
    expect(retried[0]!.description).toBe(description);
  });
}
