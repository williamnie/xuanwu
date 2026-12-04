import { expect, test } from "bun:test";
import { insertProject, useTestDatabase } from "../../testing/harness.ts";
import type { RunnerDatabase } from "../../db/database.ts";
import { createBrief } from "../briefs/briefs.ts";
import { collectBriefFacts } from "../briefs/briefFacts.ts";
import { confirmStalledWork } from "./stalledCheck.ts";
import { stalledKey, stalledWork } from "./stalledWork.ts";

// 全部为构造数据。
const open = useTestDatabase("stalled-");
const NOW = new Date("2026-12-03T01:00:00.000Z");
const ago = (hours: number) => new Date(NOW.getTime() - hours * 3_600_000).toISOString();

async function setup(): Promise<RunnerDatabase> {
  const db = await open();
  insertProject(db);
  return db;
}
function session(db: RunnerDatabase, id: string, hours: number, patch: Record<string, string> = {}): void {
  const row: Record<string, string> = { headline: "把结算页的新样式合并并上 Dev", summary: "分支合好了", remaining: "还没部署到 Dev", status: "in_progress", branch: "", project_id: "demo", ...patch };
  db.sqlite.run(`insert into external_agent_sessions(id,agent,session_id,device_id,machine,cwd,branch,title,last_prompt_at,last_turn_at,updated_at)
    values(?,'codex',?,'d1','mini','/repo','','',?,?,?)`, [id, id, ago(hours + 1), ago(hours), ago(hours)]);
  db.sqlite.run(`insert into own_session_summaries (session_key,agent,project_id,branch,headline,summary,remaining,status,started_at,last_turn_at,generated_by,updated_at)
    values (?,'codex',?,?,?,?,?,?,?,?,'model',?)`, [id, row.project_id!, row.branch!, row.headline!, row.summary!, row.remaining!, row.status!, ago(hours + 1), ago(hours), ago(hours)]);
}
const keys = (db: RunnerDatabase, now = NOW) => stalledWork(db, now).map((item) => item.session_key);

test("only unfinished work paused between one and seven days counts", async () => {
  const db = await setup();
  session(db, "codex:paused", 30);
  session(db, "codex:fresh", 20, { headline: "换首页图标素材" });
  session(db, "codex:old", 24 * 8, { headline: "整理旧的登录日志" });
  session(db, "codex:done", 40, { headline: "修复注册页报错", status: "done", remaining: "" });
  session(db, "codex:chat", 40, { headline: "问了一个数据库问题", remaining: "" });
  expect(keys(db)).toEqual(["codex:paused"]);
});

test("work that moved on in the same or another session is not mentioned", async () => {
  const again = await setup();
  session(again, "codex:a", 30);
  again.sqlite.run("update external_agent_sessions set last_prompt_at=? where id='codex:a'", [ago(1)]);
  expect(keys(again)).toEqual([]);
  const branch = await setup();
  session(branch, "codex:a", 30, { branch: "codex/pay" });
  session(branch, "codex:b", 5, { branch: "codex/pay", headline: "部署", status: "done", remaining: "" });
  expect(keys(branch)).toEqual([]);
  const words = await setup();
  session(words, "codex:a", 30, { branch: "main" });
  session(words, "codex:b", 5, { branch: "main", headline: "结算页新样式已上 Dev", summary: "合并并部署好了", status: "done", remaining: "" });
  expect(keys(words)).toEqual([]);
  const other = await setup();
  session(other, "codex:a", 30, { branch: "main" });
  session(other, "codex:b", 5, { branch: "main", headline: "排查登录慢", summary: "加了索引", status: "done", remaining: "" });
  expect(keys(other)).toEqual(["codex:a"]);
});

test("work someone is waiting for comes first, uses their request as the title, and at most three are listed", async () => {
  const db = await setup();
  ["换首页图标素材", "整理登录日志格式", "升级支付依赖版本"].forEach((headline, index) => session(db, `codex:own${index}`, 26 + index, { headline }));
  session(db, "codex:asked", 48, { remaining: "", headline: "看看分支" });
  db.sqlite.run("insert into inbox_chats (id, source, chat_key, label, created_at, updated_at) values (1, 'im', 'c1', '同事A', ?, ?)", [ago(99), ago(99)]);
  db.sqlite.run(`insert into external_events (id, source, external_id, dedupe_key, event_type, content, inbox_chat_id, sender_key, inbox_status, occurred_at)
    values (1, 'im', 'x1', 'x1', 'message', '推了 codex/a-page，帮忙上 Dev', 1, 'u1', 'covered', ?)`, [ago(51)]);
  db.sqlite.run(`insert into issues (id, project_id, title, status, source_turn_id, source_excerpt, created_at, updated_at)
    values (7, 'demo', '把 a-page 部署到 Dev', 'triage', 'inbox_chat:1', 'external_event:1', ?, ?)`, [ago(50), ago(50)]);
  db.sqlite.run(`insert into agent_turns(id,origin,provider,session_id,turn_id,status,started_at,user_text,desktop_seq)
    values('t1','desktop_hook','codex','asked','1','completed',?,'把 codex/a-page 合一下',1)`, [ago(49)]);
  const found = stalledWork(db, NOW, new Set(stalledWork(db, NOW).map(stalledKey)));
  expect(found).toHaveLength(3);
  expect(found[0]).toMatchObject({ session_key: "codex:asked", title: "把 a-page 部署到 Dev", who: "同事A" });
});

test("the morning brief says it once; new progress that pauses again is said again", async () => {
  const db = await setup();
  session(db, "codex:a", 30);
  expect(collectBriefFacts(db, { kind: "evening", now: NOW }).stalled).toEqual([]);
  const brief = await createBrief(db, { kind: "morning", now: NOW, deliver: false, stalledModel: async () => ({ output: "[1]" }), write: async () => "早报：没什么事" });
  // 模型漏写就改用确定性正文。
  expect(brief.generated_by).toBe("facts_only");
  expect(brief.body).toContain("做到一半停下的：\n- 把结算页的新样式合并并上 Dev：还没部署到 Dev（停在");
  expect(keys(db)).toEqual(["codex:a"]); // 没送达的不算说过
  db.sqlite.run("update pi_briefs set delivery_status='app_delivered'");
  expect(keys(db)).toEqual([]);
  const later = new Date(NOW.getTime() + 2 * 86_400_000);
  db.sqlite.run("update own_session_summaries set last_turn_at=?", [NOW.toISOString()]);
  db.sqlite.run("update external_agent_sessions set last_turn_at=?", [NOW.toISOString()]);
  expect(keys(db, later)).toEqual(["codex:a"]);
});

test("only what the check confirms is mentioned; when it cannot check, nothing is", async () => {
  const db = await setup();
  session(db, "codex:a", 30);
  session(db, "codex:b", 40, { headline: "升级支付依赖版本", remaining: "还没合并" });
  session(db, "codex:c", 5, { headline: "清理仓库", summary: "几个 PR 都合并了", status: "done", remaining: "" });
  let seen = "";
  const confirmed = await confirmStalledWork(db, NOW, async (request) => { seen = request.userPrompt; return { output: "[1, 9]" }; });
  expect(stalledWork(db, NOW, confirmed).map((item) => item.session_key)).toEqual(["codex:a"]);
  expect(seen).toContain("几个 PR 都合并了");
  expect((await confirmStalledWork(db, NOW, async () => { throw new Error("down"); })).size).toBe(0);
  expect((await confirmStalledWork(db, NOW)).size).toBe(0);
});
