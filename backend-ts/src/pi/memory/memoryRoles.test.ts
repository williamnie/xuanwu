import { expect, test } from "bun:test";
import { mkdir, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { useTempDirs, useTestDatabase } from "../../testing/harness.ts";
import { createPiMemoryItem, getPiMemoryItem } from "../../db/repositories/pi.ts";
import { getInboxChat } from "../../db/repositories/inbox/inboxChats.ts";
import { listInboxChatMessages } from "../../db/repositories/inbox/inboxEvents.ts";
import type { RunnerDatabase } from "../../db/database.ts";
import { buildTriageContext } from "../inbox/triageContext.ts";
import { knowLookup } from "../brain/knowLookup.ts";
import { writeUserSchedule } from "../contact/userSchedule.ts";
import { runAgentMemoryImportOnce } from "./agentMemoryImportScheduler.ts";
import { listMemoryImportCandidates } from "./memoryImport.ts";
import { retrievePiMemoryContext } from "./memoryContext.ts";

const open = useTestDatabase("memory-roles-");
const temp = useTempDirs("memory-roles-home-");
const NOW = new Date("2026-12-04T12:00:00Z");
const daysAgo = (days: number) => new Date(NOW.getTime() - days * 86_400_000);

function chat(db: RunnerDatabase, text: string): () => string {
  db.sqlite.run("insert into inbox_chats (id, source, chat_key, label, created_at, updated_at) values (1, 'im', 'c1', '同事A', ?, ?)", [NOW.toISOString(), NOW.toISOString()]);
  db.sqlite.run(`insert into external_events (id, source, external_id, dedupe_key, event_type, actor, content, inbox_chat_id, sender_key, inbox_status, occurred_at)
    values (9, 'im', 'x9', 'x9', 'message', '同事A', ?, 1, 'u1', 'pending', ?)`, [text, NOW.toISOString()]);
  return () => {
    const context = buildTriageContext(db, { chat: getInboxChat(db, 1)!, events: listInboxChatMessages(db, 1), pendingEventIds: [9] }, { now: NOW }).text;
    return context.slice(context.indexOf("## 记忆"));
  };
}
const fact = (db: RunnerDatabase, id: string, content: string, at: Date, extra: Record<string, unknown> = {}) =>
  createPiMemoryItem(db, { id, scope: "inbox_chat", scope_id: "1", kind: "project_fact", content, authority: "source_inferred",
    source_type: "inbox_triage", source_id: "im", confidence: "medium", ...extra }, { now: at });

test("triage drops old progress, keeps lasting facts, and confirmation no longer outranks relevance", async () => {
  const db = await open();
  const block = chat(db, "支付页面的文案谁来定");
  fact(db, "old", "支付页面截至 11 月 10 日尚未提测", daysAgo(20));
  fact(db, "recent", "支付页面本次改动正在自测", daysAgo(3));
  fact(db, "lasting", "支付页面的文案由同事A定稿", daysAgo(40));
  fact(db, "confirmed", "设计稿统一放在共享盘", daysAgo(40), { authority: "user_explicit", authorized_by: "u", authorized_at: NOW.toISOString() });
  const text = block();
  expect(text).not.toContain("尚未提测");
  expect(text).toContain("正在自测");
  expect(text.indexOf("由同事A定稿")).toBeGreaterThan(0);
  expect(text.indexOf("由同事A定稿")).toBeLessThan(text.indexOf("统一放在共享盘"));
});

test("imported notes never reach triage nor crowd out the user's own preferences", async () => {
  const db = await open();
  const block = chat(db, "支付页面的文案谁来定");
  createPiMemoryItem(db, { id: "pref", scope: "global", scope_id: "", kind: "user_preference", content: "回复先给结论", authority: "user_explicit", source_type: "onboarding" }, { now: daysAgo(60) });
  db.transaction(() => {
    for (let i = 0; i < 600; i++) db.sqlite.run(`insert into pi_memory_items (id, scope, scope_id, kind, content, source_type, source_id, authority, memory_key, created_at, updated_at)
      values (?, 'global', '', 'agent_memory', ?, 'agent_memory_import', '0', 'source_inferred', ?, ?, ?)`,
    [`i${i}`, `支付页面笔记 ${i}`, `agent.${i}`, NOW.toISOString(), NOW.toISOString()]);
  }).immediate();
  expect(block()).toContain("回复先给结论");
  expect(block()).not.toContain("支付页面笔记");
  const automatic = retrievePiMemoryContext(db, { taskDescription: "支付页面" }).memory_items.map(item => item.id);
  expect(automatic).toEqual(["pref"]);
  expect(JSON.stringify(knowLookup(db, { query: "支付页面笔记 599" }))).toContain("支付页面笔记 599");
});

test("nightly import files notes under their project and disables those whose source is gone, then restores them", async () => {
  const db = await open();
  const home = await temp();
  const memories = join(home, ".claude/projects/-srv-shop/memory");
  await mkdir(memories, { recursive: true });
  await mkdir(join(home, ".codex/memories"), { recursive: true });
  const write = (name: string, body: string) => writeFile(join(memories, name), `---\ntype: project\n---\n${body}\n`);
  await write("a.md", "部署前先跑结算对账");
  await write("b.md", "结算表按月分区");
  await writeFile(join(home, ".codex/memories/MEMORY.md"),
    "# Task Group: 结算\napplies_to: cwd=/srv/shop\n\n## Reusable knowledge\n- 结算 716 pass\n");
  writeUserSchedule(db, { timezone: "UTC" });
  const run = (day: number) => runAgentMemoryImportOnce({ database: db, localSkillHomeDir: home }, { now: new Date(Date.UTC(2026, 11, day, 23, 30)) });
  expect(await run(1)).toMatchObject({ status: "completed", imported: 3 });
  db.sqlite.run("update pi_memory_import_candidates set project_hint='/srv/shop/api'");
  db.sqlite.run("insert into projects (id, name, cwd, created_at, updated_at) values ('shop', 'shop', '/srv/shop', ?, ?)", [NOW.toISOString(), NOW.toISOString()]);
  expect(await run(2)).toMatchObject({ assigned: 3, gone: 0 });
  const id = (content: string) => listMemoryImportCandidates(db).find(row => row.content.includes(content))!.memory_id;
  expect(getPiMemoryItem(db, id("对账"))).toMatchObject({ scope: "project", scope_id: "shop", disabled: 0 });
  // 项目里只自动带 Claude 写的、对得上任务的；Codex 的碎片只在查询时出现。
  const inProject = (extra = {}) => retrievePiMemoryContext(db, { projectID: "shop", taskDescription: "改结算", ...extra }).memory_items.map(item => item.content).join("\n");
  expect(inProject()).toContain("结算表按月分区");
  expect(inProject()).not.toContain("716 pass");
  expect(inProject({ includeImported: true, tokenBudget: 4000 })).toContain("716 pass");
  await rm(join(memories, "b.md"));
  expect(await run(3)).toMatchObject({ gone: 1, restored: 0 });
  expect(getPiMemoryItem(db, id("分区"))!.disabled).toBe(1);
  await write("b.md", "结算表按月分区");
  expect(await run(4)).toMatchObject({ imported: 0, gone: 0, restored: 1 });
  expect(getPiMemoryItem(db, id("分区"))!.disabled).toBe(0);
  // 整个目录都读不到时，不当成「全删了」。
  await rm(join(home, ".claude"), { recursive: true });
  expect(await run(5)).toMatchObject({ gone: 0 });
});
