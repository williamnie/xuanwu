import { describe, expect, test } from "bun:test";
import { useTestDatabase, insertProject } from "../testing/harness.ts";
import { createIssue } from "../db/repositories/issueCreate.ts";
import { getIssue } from "../db/repositories/issues.ts";
import { updateIssue } from "../db/repositories/issueUpdate.ts";
import { listIssueEvents } from "../db/repositories/issueEvents.ts";
import { executeIssueStatusUpdate } from "../pi/runnerTools/runnerIssueStatusActions.ts";
import { desktopTakeoverReason } from "./piAcceptanceRetry.ts";

const openDb = useTestDatabase("takeover-status-");

describe("desktop takeover detection & human status overrides", () => {
  test("detects newer desktop_hook turn on the same provider session", async () => {
    const db = await openDb();
    const sessionId = "01a2545c-6f7a-7cf1-a718-d09aa4ffbc7d";
    db.sqlite.run(
      `insert into agent_turns (id, origin, provider, session_id, turn_id, status, started_at, user_text)
       values ('t-desktop-1', 'desktop_hook', 'codex', ?, 'turn-1', 'completed', '2026-12-08T06:39:03Z', '用浏览器去看 dev 日志')`,
      [sessionId]
    );

    const reason = await desktopTakeoverReason(db, "codex", sessionId, "2026-12-08T06:36:12Z");
    expect(reason).toContain("已在桌面端由你接管继续对话");

    const olderReason = await desktopTakeoverReason(db, "codex", sessionId, "2026-12-08T06:50:00Z");
    expect(olderReason).toBeNull();
  });

  test("allows moving in_progress directly to triage without requesting execution", async () => {
    const db = await openDb();
    insertProject(db, "demo");
    const created = createIssue(db, { project_id: "demo", title: "排查支付撤销时序", status: "todo" });
    updateIssue(db, created.id, { status: "in_progress" });
    let executionRequested = false;

    const result = await executeIssueStatusUpdate(db, {
      issue_ids: [created.id],
      reason: "用户要求先别跑了，等艺博查日志",
      status: "triage"
    }, {
      onExecutionRequested: () => { executionRequested = true; }
    });

    expect(result.status).toBe("completed");
    expect(executionRequested).toBe(false);
    expect(getIssue(db, created.id)?.status).toBe("triage");
  });

  test("allows explicit human override from failed directly to done with audit event", async () => {
    const db = await openDb();
    insertProject(db, "demo");
    const created = createIssue(db, { project_id: "demo", title: "手动跑完的任务", status: "todo" });
    updateIssue(db, created.id, { status: "failed", error: "old error" });

    // 后台回合（没有主人对话来源）不能把失败工单改成完成，只能走验收。
    const background = await executeIssueStatusUpdate(db, { issue_ids: [created.id], reason: "自行判断已完成", status: "done" });
    expect(background.status).toBe("failed");
    expect(getIssue(db, created.id)!.status).toBe("failed");

    const result = await executeIssueStatusUpdate(db, {
      issue_ids: [created.id],
      reason: "用户已手动跑完，要求改为完成",
      status: "done"
    }, { ownerSource: "runner_chat" });

    expect(result.status).toBe("completed");
    expect(result.items[0]?.reached_target).toBe(true);
    const updated = getIssue(db, created.id)!;
    expect(updated.status).toBe("done");
    expect(updated.error).toBe("");
    const overrideEvents = listIssueEvents(db, created.id, { types: ["issue.manual_done_override.v1"] });
    expect(overrideEvents).toHaveLength(1);
    expect(JSON.parse(overrideEvents[0]!.payload).actor).toBe("runner_chat");
  });
});
