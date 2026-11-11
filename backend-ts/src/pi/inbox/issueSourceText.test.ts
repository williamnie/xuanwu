import { expect, test } from "bun:test";
import type { RunnerDatabase } from "../../db/database.ts";
import { createExternalEvent } from "../../db/repositories/externalEvents.ts";
import { useTestDatabase } from "../../testing/harness.ts";

const open = useTestDatabase();
function event(db: RunnerDatabase, content: string, minute = "02") {
  const row = createExternalEvent(db, { source: "fixture", dedupe_key: crypto.randomUUID(), actor: "琳", content: "placeholder", occurred_at: `2026-11-05T06:${minute}:59+08:00` });
  // 绕过入库脱敏，确认输出路径自身会脱敏且保留正文空白。
  db.sqlite.run("update external_events set content=? where id=?", [content, row.id]);
  return `external_event:${row.id}`;
}
async function section(db: RunnerDatabase, refs: string[]) {
  return (await import("./issueSourceText.ts")).issueSourceTextSection(db, refs);
}

test("原文只包含证据消息，去重、按时间排序并逐行引用", async () => {
  const db = await open();
  const later = event(db, "  后一条\n\n第二行  ", "03");
  const earlier = event(db, "先说这件事", "01");
  event(db, "不相关消息");
  expect(await section(db, [later, earlier, later, "external_event:999999", "issue:1"])).toBe(
    "## 原文\n以下是这件事相关的原消息，未经改写。\n\n**琳** · 2026-11-05 06:01\n> 先说这件事\n\n**琳** · 2026-11-05 06:03\n>   后一条\n> \n> 第二行  "
  );
});

test("原文在输出前脱敏", async () => {
  const db = await open();
  const output = await section(db, [event(db, "password=fixture-secret\n正常内容")]);
  expect(output).toContain("[redacted]");
  expect(output).not.toContain("fixture-secret");
  expect(output).toContain("> 正常内容");
});

test("单条超过 2000 字才截断", async () => {
  const db = await open();
  const exact = await section(db, [event(db, "字".repeat(2000))]);
  expect(exact).not.toContain("已截断");
  const output = await section(db, [event(db, "字".repeat(2000) + "末尾")]);
  expect(output).toContain("> " + "字".repeat(2000) + "（已截断，全文见玄武「消息」页）");
  expect(output).not.toContain("末尾");
});

test("总长不超过 8000 字，超出后停止列举并报告剩余条数", async () => {
  const db = await open();
  const refs = Array.from({ length: 6 }, (_, i) => event(db, `${i}`.repeat(2000)));
  const output = await section(db, refs);
  expect(output.length).toBeLessThanOrEqual(8000);
  expect(output.match(/\*\*琳\*\*/g)).toHaveLength(3);
  expect(output).toEndWith("（另有 3 条没列出）");
  expect(output).not.toContain("333333");
});

test("没有可用消息时返回空字符串", async () => {
  const db = await open();
  for (const refs of [[], ["issue:1", "external_event:missing", "external_event:99999"], [event(db, " \n ")]]) {
    expect(await section(db, refs)).toBe("");
  }
});

test("已有原文时重复拼接保持描述不变", async () => {
  const db = await open();
  const { withIssueSourceText } = await import("./issueSourceText.ts");
  const refs = [event(db, "原话")];
  const first = withIssueSourceText(db, { description: "总结" }, refs);
  expect(first.description).toContain("## 原文");
  expect(withIssueSourceText(db, first, refs)).toEqual(first);
});
