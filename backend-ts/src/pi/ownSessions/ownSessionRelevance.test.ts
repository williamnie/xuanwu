import { expect, test } from "bun:test";
import { useTestDatabase } from "../../testing/harness.ts";
import type { RunnerDatabase } from "../../db/database.ts";
import { relatedOwnSessions } from "./ownSessionRelevance.ts";

// 构造数据，复现 2026-11-20 回放：会话名是简称「琳」，总结里是「王琳」；不相干的会话只因"部署""账号"等常见词凑进来。
const database = useTestDatabase("own-session-relevance-");
const NOW = new Date("2026-11-20T14:00:00.000Z");

function summary(db: RunnerDatabase, key: string, headline: string, text: string, people: string[]) {
  db.sqlite.run(`insert into own_session_summaries(session_key,agent,headline,summary,status,people_json,last_turn_at,generated_by,updated_at)
    values(?,?,?,?,?,?,?,?,?)`, [key, "codex", headline, text, "in_progress", JSON.stringify(people), "2026-11-20T09:00:00.000Z", "model", NOW.toISOString()]);
}

test("a one-character chat name matches the full name in a summary", async () => {
  const db = await database();
  summary(db, "codex:retention", "排查 Dev 会员挽留弹窗", "王琳反馈的账号已过领取截止时间", ["王琳"]);
  summary(db, "codex:other", "完成玄武部署并核验", "部署版本、账号、服务和健康检查均正常", []);
  const rows = relatedOwnSessions(db, { names: ["琳"], texts: ["老账号回到免费后不显示退出挽留，帮忙看下日志"], now: NOW });
  expect(rows.map(row => row.session_key)).toEqual(["codex:retention"]);
});

test("a single character does not match unrelated longer names", async () => {
  const db = await database();
  summary(db, "codex:a", "和琳达对接", "跟琳达确认需求", ["琳达 Smith"]);
  expect(relatedOwnSessions(db, { names: ["琳"], texts: ["在吗"], now: NOW })).toEqual([]);
});

test("keywords alone need a strong overlap", async () => {
  const db = await database();
  summary(db, "codex:deploy", "部署官网页面到 Dev", "AI Filter Remover 页面部署到 Dev，Tools 卡片和 SEO 标题已核对", []);
  summary(db, "codex:weak", "部署玄武", "部署完成，健康检查正常", []);
  const rows = relatedOwnSessions(db, { names: [], texts: ["AI Filter Remover 页面没问题，Tools 卡片和 SEO 标题都对，可以推正式"], now: NOW });
  expect(rows.map(row => row.session_key)).toEqual(["codex:deploy"]);
});

test("same project alone without keyword or person overlap does not trigger false session links", async () => {
  const db = await database();
  db.sqlite.run(`insert into own_session_summaries(session_key,agent,project_id,headline,summary,status,people_json,last_turn_at,generated_by,updated_at)
    values('codex:movo','codex','movo-web','修复多轨白模画面','调整 Web 多轨渲染与时间轴','in_progress','[]','2026-11-20T09:00:00.000Z','model',?)`, [NOW.toISOString()]);
  const unrelated = relatedOwnSessions(db, { names: ["许威洋"], projectId: "movo-web", texts: ["以后谁来负责发正式版呢"], now: NOW });
  expect(unrelated).toEqual([]);
});
