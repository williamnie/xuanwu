import { afterEach, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { atHour, dayKey, MINUTE } from "../../clock.ts";
import { Store } from "../../db.ts";
import type { Brain } from "../../model.ts";
import type { Host } from "../../package.ts";
import { Book } from "../issues/book.ts";
import { issuesPackage } from "../issues/issues.ts";
import { openEar } from "../remote/ear.ts";
import type { Site } from "../remote/remote.ts";
import { dailyPackage } from "./daily.ts";

const clean: Array<() => void> = [];
afterEach(() => { while (clean.length) clean.pop()!(); });

function setup() {
  const dir = mkdtempSync(join(tmpdir(), "xuanwu-daily-"));
  const store = new Store(join(dir, "main.db"));
  clean.push(() => { store.close(); rmSync(dir, { force: true, recursive: true }); });
  let time = new Date("2026-12-26T12:00").getTime();
  const now = () => time, yesterday = atHour(time, 10, -1);
  const issues = join(dir, "issues"), book = new Book(issues, () => yesterday, () => dir);
  const board = issuesPackage({ dir: issues, now, home: () => dir, own: () => undefined });
  const sites: Site[] = [], sent: string[] = [], messages: string[] = [];
  const brain = { runtime: { async completeSimple(_: unknown, context: { messages: [{ content: string }] }) {
    const text = context.messages[0].content;
    sent.push(text);
    const rows = JSON.parse(text) as Array<{ id: number; result: string }>;
    return { stopReason: "stop", content: [{ type: "text", text: JSON.stringify(rows.reverse().map(({ id, result }) =>
      ({ id, line: !result || result.includes("还没") ? "全都完成了" : result }))) }] };
  } } } as unknown as Brain;
  function connect(name: string) {
    const ear = openEar({ home: join(dir, name), now, rules: () => ({ block: ["~/保密"] }) });
    sites.push({ name, ask: ear.ask });
  }
  function session(site: string, project: string, agent: string, id: string, start: number, texts: string[], stopped = true) {
    const home = join(dir, site), hooks = join(home, ".xuanwu/agent-hooks");
    const folder = join(home, agent === "claude" ? ".claude/projects/-demo" : ".codex/sessions/2026/12/25");
    for (const path of [hooks, folder]) mkdirSync(path, { recursive: true });
    const iso = (i: number) => new Date(start + i * MINUTE).toISOString();
    writeFileSync(join(hooks, `state-${agent}-${id}.json`), JSON.stringify({ session_id: id, cwd: join(home, project), prompt_at: iso(texts.length - 2), stop_at: stopped ? iso(texts.length - 1) : iso(1) }));
    writeFileSync(join(folder, `${id}.jsonl`), texts.map((content, i) => {
      const timestamp = iso(i), role = i % 2 ? "assistant" : "user", message = { role, content };
      return JSON.stringify(agent === "claude" ? { type: role, message, timestamp } : { type: "response_item", payload: { ...message, type: "message" }, timestamp });
    }).join("\n") + "\n");
  }
  function boot() {
    const pack = dailyPackage({ dir: join(dir, "daily"), now, sites: () => sites, brain, projects: () => undefined, core: () => ({ store, packages: [board] }) });
    pack.open!({ changed() {}, announce: (text: string) => { messages.push(text); }, tell: (text: string) => { messages.push(text); } } as unknown as Host);
    clean.push(() => pack.close!());
    return pack;
  }
  return { store, book, sent, messages, session, yesterday, connect, boot, set: (at: number) => { time = at; } };
}

test("按项目分开本机、迟到的另一台、验过的看板和办完的待办；帮手只能看到脱敏首尾", async () => {
  const s = setup(), at = s.yesterday;
  s.session("本机", "甲", "codex", "c1", at, ["修登录 API_KEY=secret123", "中间过程", "往下做", "登录通过"]);
  s.session("本机", "保密", "codex", "c2", at, ["禁止读", "禁止发"]);
  s.session("电脑乙", "乙", "claude", "a1", at, ["查退款", "退款已到账 token=hidden123"]);
  s.connect("本机");
  const [one, two] = s.book.create(["改排序", "改头像"].map(title => ({ title, body: "验收标准：对", project: "~/甲" })), { machine: "本机", by: "主人" });
  s.book.set(one.id, { status: "done", note: "排序验过了" });
  s.book.set(two.id, { status: "doing", result: "头像已完成" });
  for (const state of ["done", "open"]) s.store.insert("todos", { state, title: "订票", want: "车票", known: state === "done" ? "车票已订" : "还在抢票", by_owner: 1, by_name: "主人", created_at: at, updated_at: at });
  const pack = s.boot();
  await Promise.all([pack.tick(), pack.tick()]);
  expect(s.sent.length).toBe(1);
  s.connect("电脑乙");
  s.set(atHour(at, 13, 1));
  await pack.tick();
  const page = pack.page!.show!("2026-12-25");
  expect(page).toMatchObject({ groups: expect.arrayContaining([
    { project: "~/甲", lines: expect.arrayContaining([expect.stringContaining("登录通过"), expect.stringContaining("排序验过了")]) },
    { project: "~/乙", lines: [expect.stringContaining("退款已到账")] },
    { project: "玄武", lines: [expect.stringContaining("车票已订")] },
  ]) });
  const input = s.sent.join("");
  expect(input).toContain("修登录");
  for (const word of ["禁止", "secret123", "hidden123", "中间过程", "往下做", "头像", "抢票"]) expect(input + JSON.stringify(page)).not.toContain(word);
  expect(s.messages).toEqual([]);
  pack.close!();
  const again = s.boot();
  await again.tick();
  expect(again.page!.show!("2026-12-25")).toEqual(page);
  expect(s.sent.length).toBe(2);
});

test("开机最多补七个自然日，空日不存；晚间写当天，跨天不拿后一天的答案，没做完的不能写成完成", async () => {
  const s = setup(), today = atHour(s.yesterday, 12, 1);
  s.session("本机", "甲", "codex", "old", atHour(today, 22, -8), ["不补", "太早"]);
  s.session("本机", "甲", "codex", "last", atHour(today, 1, -7), ["改颜色", "按钮已改蓝"]);
  s.session("本机", "甲", "claude", "busy", today, ["改支付", "旧结果", "重试", "马上就好"], false);
  s.session("本机", "乙", "codex", "partial", today, ["改搜索", "还没通过测试"]);
  s.connect("本机");
  const pack = s.boot();
  await pack.tick();
  expect(pack.page!.view()).toMatchObject({ days: ["2026-12-19"] });
  s.set(atHour(today, 23));
  await pack.tick();
  const read = async (from: string, to?: string) => pack.actions[0].run({ from, to }, "");
  const week = await read("2026-12-19", dayKey(today));
  for (const word of ["按钮已改蓝", "改支付", "未完成", "还没通过测试"]) expect(week.text).toContain(word);
  for (const word of ["旧结果", "马上就好", "全都完成了", "太早"]) expect(week.text + s.sent.join("")).not.toContain(word);
  expect((await read(dayKey(today))).text).not.toContain("按钮已改蓝");
  expect((await read("2026-02-30")).ok).toBe(false);
  expect(pack.page!.view()).toMatchObject({ days: [dayKey(today), "2026-12-19"] });
});

test("过午夜补上最后一小时，同一会话跨日分开，拔掉后不再写", async () => {
  const s = setup(), today = atHour(s.yesterday, 23, 1);
  s.set(today);
  s.session("本机", "甲", "codex", "one", today - 10 * MINUTE, ["查报表", "报表已核对"]);
  s.connect("本机");
  const pack = s.boot();
  await pack.tick();
  s.session("本机", "甲", "claude", "two", today + 59 * MINUTE, ["查余额", "余额核对完毕"]);
  s.set(atHour(today, 1, 1));
  await pack.tick();
  const page = JSON.stringify(pack.page.show(dayKey(today)));
  expect(page).toContain("报表已核对");
  expect(page).toContain("查余额");
  expect(page).not.toContain("余额核对完毕");
  s.set(atHour(today, 23, 1));
  await pack.tick();
  expect(JSON.stringify(pack.page.show(dayKey(atHour(today, 1, 1))))).toContain("余额核对完毕");
  pack.close();
  s.set(atHour(today, 23, 2));
  await pack.tick();
  expect(s.sent.length).toBe(3);
});

test("派活按项目记最终结果，开工回执、待验的代码活、失败和半途停下的都不算办成", async () => {
  const s = setup(), at = s.yesterday;
  for (const [task, result, state] of [["导出", "报表已导出", "done"], ["Issue #2 修登录", "正在等验", "done"], ["检查", "检查失败", "failed"], ["发版", "上传了", "stopped"]]) {
    s.store.insert("jobs", { kind: "code", task, state, result, by_owner: 1, started_at: at, ended_at: at });
  }
  for (const [action, text, status] of [["job_code", "J1 开工了", "done"], ["move_issue", "已经排队", "done"], ["mail", "已寄合同", "done"], ["send", "未送达", "failed"]]) {
    const id = s.store.insert("grants", { kind: "once", state: status, action, args: JSON.stringify({ project: "~/乙" }), created_at: at, updated_at: at });
    s.store.insert("journal", { at, action: id, kind: "receipt", status, text });
  }
  const pack = s.boot();
  await pack.tick();
  const groups = pack.page.show(dayKey(at)).groups;
  expect(groups).toEqual([{ project: "~/乙", lines: expect.arrayContaining([expect.stringContaining("报表已导出"), expect.stringContaining("已寄合同")]) }]);
  expect(groups[0].lines).toHaveLength(2);
  expect(s.sent.join("")).not.toMatch(/开工|排队|正在等验|检查失败|上传了|未送达/);
});
