import { describe, expect, test } from "bun:test";
import { insertIssue, insertProject, useTestDatabase } from "../../testing/harness.ts";
import { feedProjectSignals, PROJECT_SIGNAL_EVENT } from "./matterProjectSignals.ts";
import { runMatterSessions } from "./matterSession.ts";
import { recordIssueFailed } from "./matterIssueEvents.ts";
import { matterForEntity, pendingMatterEvents, readMatterView } from "./matterStore.ts";
import { getIssue } from "../../db/repositories/issues.ts";

// v0.4.0 M2.8（大纲 §4）：项目体检的信号写成 Matter 事件交给主 Pi。全部为构造数据。
const open = useTestDatabase("matter-project-signals-");
const NOW = new Date("2026-12-06T12:00:00Z");
const at = (hoursAgo: number) => new Date(NOW.getTime() - hoursAgo * 3_600_000).toISOString();

describe("项目信号交给大脑", () => {
  test("卡住的 issue 和项目暂停写成待决事件，同一信号只写一次；没决定时进简报", async () => {
    const db = await open();
    insertProject(db, "demo");
    const stuck = insertIssue(db, { project_id: "demo", title: "迁移脚本", status: "in_progress" });
    db.sqlite.run("update issues set updated_at=? where id=?", [at(5), stuck]);
    db.sqlite.run(`insert into project_holds (project_id, reason, message, hold_since, updated_at) values ('demo', 'dirty_worktree', '工作区有未提交改动', ?, ?)`, [at(1), at(1)]);

    expect(feedProjectSignals(db, NOW).events).toBe(2);
    expect(feedProjectSignals(db, NOW).events).toBe(0);
    const stuckMatter = matterForEntity(db, "issue", stuck)!;
    const holdMatter = matterForEntity(db, "project_hold", "demo:project_hold:dirty_worktree")!;
    const kinds = pendingMatterEvents(db).filter((event) => event.kind === PROJECT_SIGNAL_EVENT);
    expect(kinds.map((event) => [event.matter_id, event.payload.reason])).toEqual(expect.arrayContaining([
      [stuckMatter, "stale_issue"], [holdMatter, "project_hold:dirty_worktree"]
    ]));

    await runMatterSessions(db, { immediate: true, decide: async () => undefined });
    const delivered = readMatterView(db, holdMatter)!.events.find((event) => event.kind === "delivered");
    expect(delivered?.payload).toMatchObject({ mode: "brief", actor: "fallback" });
  });

  test("验收已经报过的失败不重复；等主人的交给 needs_owner；超过 3 天的旧信号不写", async () => {
    const db = await open();
    insertProject(db, "demo");
    const failed = insertIssue(db, { project_id: "demo", title: "已报失败", status: "failed" });
    db.sqlite.run("update issues set updated_at=? where id=?", [at(1), failed]);
    recordIssueFailed(db, getIssue(db, failed)!, { reason: "构建失败", fingerprint: "fp-failed" });
    const waiting = insertIssue(db, { project_id: "demo", title: "等主人", status: "needs_user" });
    db.sqlite.run("update issues set updated_at=? where id=?", [at(1), waiting]);
    const old = insertIssue(db, { project_id: "demo", title: "很久以前失败", status: "failed" });
    db.sqlite.run("update issues set updated_at=? where id=?", [at(24 * 5), old]);

    expect(feedProjectSignals(db, NOW).events).toBe(0);
  });
});
