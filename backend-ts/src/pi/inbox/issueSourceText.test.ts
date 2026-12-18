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

test("自动补入同会话紧邻的本人发起与回应消息，并纳入其附件清单与本地时区", async () => {
  const db = await open();
  const { upsertInboxChat } = await import("../../db/repositories/inbox/inboxChats.ts");
  const { issueAttachmentSection } = await import("./attachments.ts");
  const { writeUserSchedule } = await import("../contact/userSchedule.ts");
  writeUserSchedule(db, { timezone: "Asia/Shanghai" });
  const chat = upsertInboxChat(db, { source: "dingtalk", chat_key: "cid-10", chat_type: "direct", label: "赵艺博" });
  const insert = (opts: { actor: string; isSelf: boolean; content: string; at: string; attachments?: unknown[] }) => {
    const row = createExternalEvent(db, {
      source: "dingtalk", dedupe_key: crypto.randomUUID(), actor: opts.actor, content: opts.content, occurred_at: opts.at
    });
    db.sqlite.run(
      "update external_events set inbox_chat_id=?, is_self=?, attachments_json=? where id=?",
      [chat.id, opts.isSelf ? 1 : 0, JSON.stringify(opts.attachments ?? []), row.id]
    );
    return row.id;
  };

  // 太早的本人消息（超过 30 分钟）不应带入
  insert({ actor: "聂志海", isSelf: true, content: "一小时前的旧消息", at: "2026-12-18T02:00:00.000Z" });
  // 紧邻的本人发起消息 + 图片附件
  const selfAsk = insert({
    actor: "聂志海", isSelf: true, content: "[图片消息]博哥，这几个提交可以上线么", at: "2026-12-18T03:16:36.000Z",
    attachments: [{ kind: "image", name: "", remote_ref: "{\"media_id\":\"m1\"}", local_ref: "" }]
  });
  // 中间夹一条自动回复
  insert({ actor: "赵艺博", isSelf: false, content: "[自动回复]你好，我在请假中", at: "2026-12-18T03:16:37.000Z" });
  // 对方回复（被分拣进 evidence_refs）
  const reply1 = insert({ actor: "赵艺博", isSelf: false, content: "帮我 revert 吧", at: "2026-12-18T03:25:48.000Z" });
  const reply2 = insert({ actor: "赵艺博", isSelf: false, content: "或者你review 一下", at: "2026-12-18T03:26:00.000Z" });
  // 紧随的本人回应
  insert({ actor: "聂志海", isSelf: true, content: "okk ,那我先看看", at: "2026-12-18T03:26:37.000Z" });
  // 10 分钟后的本人消息不应带入
  insert({ actor: "聂志海", isSelf: true, content: "十分钟后的另一件事", at: "2026-12-18T03:36:37.000Z" });

  const refs = [`external_event:${reply1}`, `external_event:${reply2}`];
  const output = await section(db, refs);
  expect(output).toContain("**本人（聂志海）** · 2026-12-18 11:16");
  expect(output).toContain("**赵艺博** · 2026-12-18 11:25");
  expect(output).toContain("> [图片消息]博哥，这几个提交可以上线么");
  expect(output).toContain("> 帮我 revert 吧");
  expect(output).toContain("> 或者你review 一下");
  expect(output).toContain("> okk ,那我先看看");
  expect(output).not.toContain("一小时前的旧消息");
  expect(output).not.toContain("[自动回复]");
  expect(output).not.toContain("十分钟后的另一件事");
  // UTC 时间已转为本地时区（不再直接显示原始 03:25 除非当前时区恰为 UTC）
  expect(output.indexOf("这几个提交可以上线么")).toBeLessThan(output.indexOf("帮我 revert 吧"));
  expect(output.indexOf("或者你review 一下")).toBeLessThan(output.indexOf("okk ,那我先看看"));

  // 本人发起消息中的图片附件也应自动进入附件清单
  const attachments = issueAttachmentSection(db, refs);
  expect(attachments).toContain(`xuanwu attachment get ${selfAsk}:0`);
});

test("证据之间的本人消息不挤掉紧随最后一条证据的本人回应", async () => {
  const db = await open();
  const { upsertInboxChat } = await import("../../db/repositories/inbox/inboxChats.ts");
  const { issueSourceEventIds } = await import("./issueSourceText.ts");
  const chat = upsertInboxChat(db, { source: "dingtalk", chat_key: "cid-11", chat_type: "direct", label: "甲" });
  const insert = (actor: string, isSelf: boolean, content: string, at: string) => {
    const row = createExternalEvent(db, { source: "dingtalk", dedupe_key: crypto.randomUUID(), actor, content, occurred_at: at });
    db.sqlite.run("update external_events set inbox_chat_id=?, is_self=? where id=?", [chat.id, isSelf ? 1 : 0, row.id]);
    return row.id;
  };
  const first = insert("甲", false, "第一条", "2026-12-18T03:00:00.000Z");
  const within = [1, 2, 3].map((n) => insert("我", true, `中间 ${n}`, `2026-12-18T03:0${n}:00.000Z`));
  const last = insert("甲", false, "最后一条", "2026-12-18T03:05:00.000Z");
  const follow = insert("我", true, "好，我来看", "2026-12-18T03:06:00.000Z");
  expect(issueSourceEventIds(db, [`external_event:${first}`, `external_event:${last}`])).toEqual([first, ...within, last, follow]);
});
