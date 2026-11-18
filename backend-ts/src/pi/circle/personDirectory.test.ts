import { expect, test } from "bun:test";
import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openDatabase } from "../../db/database.ts";
import type { DirectoryEntry } from "../../integrations/sourcePlugins/pluginDirectory.ts";
import { useDatabaseCleanup } from "../../testing/harness.ts";
import { ingestInboxEvent } from "../inbox/inboxIngest.ts";
import type { TriageModel } from "../inbox/triageRunner.ts";
import { circlePeople } from "./circleView.ts";
import { readDirectory, refreshDirectory, relationTo, SELF_KEY, type DirectoryLookup } from "./personDirectory.ts";
import { parseTopics, refreshPersonTopics } from "./personTopics.ts";

// 圈子 · 人：通讯录关系与"最近在聊"（personal-agent-experience 10.5）。全部为构造数据、假插件、假模型。
const trackDatabase = useDatabaseCleanup();
const NOW = new Date("2026-11-06T02:00:00.000Z");
const person = (user_id: string, dept: string, manager = ""): DirectoryEntry => ({ user_id, name: "", title: "前端", departments: [{ id: dept, name: `部门${dept}` }], manager_user_id: manager });

async function setup() {
  const db = await openDatabase({ stateDir: join(await mkdtemp(join(tmpdir(), "xuanwu-circle-dir-")), "state") }).then(trackDatabase);
  const say = (id: string, minutes: number, sender: string, name: string, text: string, isSelf = false, chat = `c-${sender}`) => ingestInboxEvent(db, {
    type: "event", id, occurred_at: new Date(NOW.getTime() - minutes * 60_000).toISOString(), chat: { key: chat, type: "direct", label: isSelf ? "" : name },
    thread_key: "", sender: { key: sender, name }, is_self: isSelf, text, truncated: false, reply_target: null, hints: {}, url: null
  }, { source: "dingtalk", selfIds: ["me"], now: NOW });
  say("1", 300, "u-a", "孟浩", "工具页部署到 dev 了吗");
  say("2", 290, "me", "我", "部署好了", true, "c-u-a");
  say("3", 280, "u-a", "孟浩", "8 个页面都 ok，可以推正式");
  say("4", 270, "u-a", "孟浩", "www 和不带 www 两个地址是怎么回事");
  say("5", 260, "u-b", "李四", "黑五弹窗文案改好了");
  return db;
}

test("relations come from the directory: reports to you, your manager, same or other department", () => {
  const me = person("me-id", "10", "boss-id");
  expect(relationTo(me, person("a", "10", "me-id"))).toBe("reports_to_you");
  expect(relationTo(me, person("boss-id", "1"))).toBe("your_manager");
  expect(relationTo(me, person("b", "10"))).toBe("same_department");
  expect(relationTo(me, person("c", "20"))).toBe("other_department");
  expect(relationTo(null, person("c", "20"))).toBe("");
});

test("the directory is looked up for recent senders, cached for 7 days, retried a day after a failure", async () => {
  const db = await setup();
  const asked: string[][] = [];
  const lookup: DirectoryLookup = async (_source, keys) => {
    asked.push(keys);
    return { ok: true, self: person("me-id", "10"), people: new Map([["u-a", person("a-id", "10", "me-id")]]) };
  };
  expect(await refreshDirectory(db, { sources: ["dingtalk"], lookup, now: NOW })).toBe(1);
  expect(asked[0]!.sort()).toEqual(["u-a", "u-b"]);
  expect(readDirectory(db, "dingtalk", SELF_KEY)?.user_id).toBe("me-id");
  expect(readDirectory(db, "dingtalk", "u-b")?.error).toContain("没有");
  await refreshDirectory(db, { sources: ["dingtalk"], lookup, now: new Date(NOW.getTime() + 3_600_000) });
  expect(asked).toHaveLength(1); // 都还新鲜
  await refreshDirectory(db, { sources: ["dingtalk"], lookup, now: new Date(NOW.getTime() + 25 * 3_600_000) });
  expect(asked[1]).toEqual(["u-b"]); // 查不到的一天后再试
  const failing: DirectoryLookup = async () => ({ ok: false, error: "未授权通讯录" });
  await refreshDirectory(db, { sources: ["dingtalk"], lookup: failing, now: new Date(NOW.getTime() + 8 * 86_400_000) });
  expect(readDirectory(db, "dingtalk", "u-a")?.user_id).toBe("a-id"); // 失败不覆盖已经查到的
});

test("the circle groups people and shows relation, open items and what you have been talking about", async () => {
  const db = await setup();
  await refreshDirectory(db, { sources: ["dingtalk"], lookup: async () => ({ ok: true, self: person("me-id", "10"), people: new Map([["u-a", person("a-id", "10", "me-id")], ["u-b", person("b-id", "20")]]) }), now: NOW });
  const prompts: string[] = [];
  const model: TriageModel = async (request) => {
    prompts.push(request.userPrompt);
    const chatId = Number(/会话(\d+)/.exec(request.userPrompt)?.[1]);
    return { output: JSON.stringify({ topics: [{ date: "11-06", text: "工具页推正式", chat_id: chatId }, { date: "11-05", text: "编的", chat_id: 999 }] }), model: "fake" };
  };
  expect(await refreshPersonTopics(db, model, NOW)).toBe(1); // 李四只有一条消息，不写
  expect(prompts[0]).toContain("用户：部署好了");
  expect(await refreshPersonTopics(db, model, NOW)).toBe(0); // 没有新消息
  const people = circlePeople(db, NOW);
  const meng = people.find((item) => item.person_key === "u-a")!;
  expect(meng).toMatchObject({ relation: "reports_to_you", relation_label: "汇报给你", title: "前端", group: "frequent", week_messages: 3 });
  expect(meng.topics.map((topic) => topic.text)).toEqual(["工具页推正式"]);
  expect(meng.direct_chat_id).toBeGreaterThan(0);
  expect(people.find((item) => item.person_key === "u-b")).toMatchObject({ relation: "other_department", group: "other_department" });
  expect(() => parseTopics("不是 JSON", [])).toThrow();
});


test("scheduled directory refresh recovers stored group titles and preserves known or concurrently renamed groups", async () => {
  const db = await setup();
  for (const [key, label] of [["cidABC123", "群聊 …ABC123"], ["cid空", ""], ["cidKnown", "既有群名"]]) {
    db.sqlite.run("insert into inbox_chats(source,chat_key,chat_type,label) values ('dingtalk',?,'group',?)", [key!, label!]);
  }
  await refreshDirectory(db, { sources: ["dingtalk"], now: NOW, supportsGroupNames: () => true, lookup: async (_source, _keys, groups) => {
    expect(groups?.sort()).toEqual(["cidABC123", "cid空"]);
    db.sqlite.run("update inbox_chats set label='期间改名' where chat_key='cid空'");
    return { ok: true, self: null, people: new Map(), groups: new Map([["cidABC123", "需求群"], ["cid空", "旧名"], ["cidKnown", "错误"]]) };
  } });
  expect(db.sqlite.query<{ label: string }, []>("select label from inbox_chats where chat_type='group' order by chat_key").all().map(row => row.label))
    .toEqual(["需求群", "既有群名", "期间改名"]);
});
