import { Database } from "bun:sqlite";
import { afterEach, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { atHour, dayKey, MINUTE } from "../../clock.ts";
import { Store } from "../../db.ts";
import { Journal } from "../../journal.ts";
import { Projects } from "../projects/book.ts";
import type { Brain } from "../../model.ts";
import type { Host } from "../../package.ts";
import { Book } from "../issues/book.ts";
import { issuesPackage } from "../issues/issues.ts";
import { openEar } from "../remote/ear.ts";
import type { Site } from "../remote/remote.ts";
import { dailyPackage } from "./daily.ts";

const clean: Array<() => void> = [];
afterEach(() => { while (clean.length) clean.pop()!(); });

function setup(reply?: (rows: Array<{ id: number; result: string; source: string }>) => unknown) {
  const dir = mkdtempSync(join(tmpdir(), "xuanwu-daily-"));
  const store = new Store(join(dir, "main.db"));
  clean.push(() => { store.close(); rmSync(dir, { force: true, recursive: true }); });
  let time = new Date("2026-12-26T12:00").getTime();
  const now = () => time, yesterday = atHour(time, 10, -1);
  const issues = join(dir, "issues"), book = new Book(issues, () => yesterday, () => dir);
  const board = issuesPackage({ dir: issues, now, home: () => dir, own: () => undefined });
  const sites: Site[] = [], sent: string[] = [], messages: string[] = [];
  const prompts: string[] = [];
  const brain = { runtime: { async completeSimple(_: unknown, context: { systemPrompt: string; messages: [{ content: string }] }) {
    const text = context.messages[0].content;
    prompts.push(context.systemPrompt);
    sent.push(text);
    const rows = JSON.parse(text) as Array<{ id: number; result: string; source: string }>;
    const answer = reply ? reply(rows) : rows.reverse().map(({ id, result }) =>
      ({ id, line: !result || result.includes("还没") ? "全都完成了" : result }));
    return { stopReason: "stop", content: [{ type: "text", text: JSON.stringify(answer) }] };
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
  const projects = new Projects(join(dir, "projects"), { now, here: "本机", reserved: () => [] });
  clean.push(() => projects.close());
  function boot() {
    const pack = dailyPackage({ dir: join(dir, "daily"), now, sites: () => sites, brain, projects: () => projects, core: () => ({ store, packages: [board] }) });
    pack.open!({ changed() {}, announce: (text: string) => { messages.push(text); }, tell: (text: string) => { messages.push(text); } } as unknown as Host);
    clean.push(() => pack.close!());
    return pack;
  }
  return { dir, store, book, projects, sent, prompts, messages, session, yesterday, connect, boot, set: (at: number) => { time = at; } };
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
  expect(s.prompts[0]).toContain("不要报幕");
  expect(s.prompts[0]).toContain("只回 JSON 数组");
  expect(s.prompts[0]).not.toContain("本人第一人称");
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

test("假帮手实际收到的要求和结果不含 Cookie 各段或 JSON access_key", async () => {
  const s = setup();
  s.session("本机", "甲", "codex", "secret", s.yesterday, [
    "检查登录\nCookie: sid=fakeCookieA; prefs=fakeCookieB",
    '检查完毕 {"access_key":"fakeAccessKey","note":"保留说明"}',
  ]);
  s.connect("本机");
  const pack = s.boot();
  await pack.tick();
  expect(s.sent).toHaveLength(1);
  const text = s.sent[0];
  expect(text).toContain("检查登录");
  expect(text).toContain("保留说明");
  expect(text).not.toMatch(/fakeCookieA|fakeCookieB|fakeAccessKey/);
  expect(JSON.stringify(pack.page.show(dayKey(s.yesterday)))).not.toMatch(/fakeCookieA|fakeCookieB|fakeAccessKey/);
});

test("跨午夜只发各自会话的第一句和最终答复，单独补后一天也不发追问", async () => {
  const s = setup(), midnight = atHour(s.yesterday, 0, 1);
  s.connect("本机");
  const pack = s.boot();
  await pack.tick();
  for (const agent of ["claude", "codex"]) {
    s.session("本机", agent, agent, agent, midnight - 3 * MINUTE,
      [agent + "首问", "中间答复", "午夜之前追问", "跨日中间答复", "午夜之后追问", agent + "最终答复"]);
  }
  s.set(atHour(midnight, 23));
  await pack.tick();
  const pairs = () => s.sent.flatMap(text => JSON.parse(text)).filter(row => row.result)
    .map(row => [row.request, row.result]).sort();
  const expected = [["claude首问", "claude最终答复"], ["codex首问", "codex最终答复"]];
  expect(pairs()).toEqual(expected);
  pack.close();
  const again = s.boot();
  await again.tick();
  expect(pairs()).toEqual(expected);
  expect(s.sent.join("")).not.toMatch(/追问|中间答复/);
});

test("长结果开头、中段、结尾的失败和未上线结论在出站和最终日报都留下", async () => {
  const s = setup(), pad = "检查过程正常。".repeat(340);
  s.session("本机", "甲", "claude", "long", s.yesterday, ["核对发布", "构建失败。" + pad + "验收未通过。" + pad + "仍未上线。"]);
  s.session("本机", "乙", "codex", "shorter", s.yesterday, ["核对测试", "准备就绪。".repeat(60) + "测试失败，未上线。" + "附录说明。".repeat(60)]);
  s.connect("本机");
  const pack = s.boot();
  await pack.tick();
  const groups = pack.page.show(dayKey(s.yesterday)).groups;
  for (const [project, words] of [["甲", ["构建失败", "验收未通过", "仍未上线"]], ["乙", ["测试失败", "未上线"]]] as const) {
    const line = groups.find(one => one.project === "~/" + project)!.lines[0];
    for (const word of words) {
      expect(s.sent.join("")).toContain(word);
      expect(line).toContain(word);
    }
    expect(line.length).toBeLessThan(330);
  }
});

test("远端只读代码活没有开工授权，按活号、实际电脑和目录找项目", async () => {
  const s = setup(), at = s.yesterday, journal = new Journal(s.store, { now: () => at });
  for (const machine of ["本机", "远端"]) {
    s.projects.report(machine, "/home/demo", [{ path: "/srv/shop", remote: null, usedAt: at }], []);
    s.projects.set(s.projects.at(machine, "/srv/shop")!.id, { new_name: machine + "商店" });
  }
  const id = s.store.insert("jobs", { kind: "code_look", task: "查报表", state: "done", result: "汇总无误", started_at: at, ended_at: at, by_owner: 1 });
  journal.log({ job: "J" + id })("file", "code", { path: "/srv/shop/src", machine: "远端" });
  journal.log({ job: "J99" })("file", "code", { path: "/srv/shop/src", machine: "本机" });
  const pack = s.boot();
  await pack.tick();
  expect(pack.page.show(dayKey(at)).groups).toEqual([{ project: "远端商店", lines: [expect.stringContaining("汇总无误")] }]);
});

test("已完成待办隔天原样保存，重新开机也不再记一次或再送帮手", async () => {
  const s = setup(), at = s.yesterday;
  const id = s.store.insert("todos", { title: "订车票", want: "车票", known: "预订成功", state: "done", created_at: at, updated_at: at, by_owner: 1, by_name: "主人" });
  const pack = s.boot();
  await pack.tick();
  pack.close();
  s.store.run("update todos set updated_at=? where id=?", atHour(at, 14, 1), id);
  s.set(atHour(at, 23, 1));
  const again = s.boot();
  await again.tick();
  expect(again.page.view().days).toEqual([dayKey(at)]);
  expect(s.sent).toHaveLength(1);
});

test("整天归纳，合并验收例外，跨话题不拼接首问，日常与待确认各自展示", async () => {
  const s = setup(rows => {
    const id = (word: string) => rows.find(row => row.result.includes(word))!.id;
    const ids = rows.filter(row => row.source.startsWith("Issue")).map(row => row.id);
    return [
      { title: "商店完成两项验收", lead: "手机也能查看订单了。", ids },
      { kind: "progress", label: "订单", text: "支持查看和筛选订单。", ids },
      { kind: "pending", label: "客户端", text: "TestFlight 仍待处理。", ids: [id("TestFlight")] },
      { kind: "routine", label: "日常", text: "灯已关闭。", ids: [id("已关灯")] },
    ];
  });
  const at = s.yesterday;
  for (const title of ["查看订单", "筛选订单"]) {
    const [one] = s.book.create([{ title, body: "验收标准：可用", project: "~/商店" }], { machine: "本机", by: "主人" });
    s.book.set(one.id, { status: "done", note: "只放行旧截图差异" });
  }
  s.session("本机", "客户端", "codex", "a", at, ["安卓发包", "过程", "iOS 呢", "TestFlight 仍待处理。<oai-mem-citation>隐藏引用</oai-mem-citation>"]);
  s.session("本机", "日常", "claude", "b", at, ["关灯", "已关灯"]);
  s.connect("本机");
  const pack = s.boot();
  await pack.tick();
  const page = pack.page.show(dayKey(at));
  expect(page).toMatchObject({ report: {
    title: "商店完成两项验收", lead: "手机也能查看订单了。",
    progress: [{ label: "订单", text: "支持查看和筛选订单。" }],
    pending: [{ label: "客户端", text: "TestFlight 仍待处理。" }],
    routine: [{ label: "日常", text: "灯已关闭。" }],
    issues: [{ ref: "#1", text: "查看订单" }, { ref: "#2", text: "筛选订单" }],
    exceptions: [expect.stringContaining("只放行旧截图差异")],
  } });
  expect(JSON.stringify(page)).not.toMatch(/安卓发包|oai-mem|隐藏引用/);
  expect(s.sent.join("")).not.toContain("隐藏引用");
  expect((await pack.actions[0].run({ from: dayKey(at) }, "")).text).toContain("商店完成两项验收");
  pack.close();
  const again = s.boot();
  await again.tick();
  expect(again.page.show(dayKey(at))).toEqual(page);
  expect(s.sent).toHaveLength(1);
});

test("摘要引用不存在的记录、抹去失败或把没答复的会话说成已完成时，仍有保守的简版和明细", async () => {
  for (const ids of [[99], [0], [1]]) {
    const s = setup(() => [
      { title: "已经上线", lead: "全都完成了", ids },
      { kind: "progress", label: "发布", text: "已经上线", ids },
    ]);
    s.session("本机", "商店", "codex", "one", s.yesterday, ["发布", "构建失败，还没上线"]);
    s.session("本机", "商店", "claude", "two", s.yesterday, ["核对库存", "收到", "继续", "处理中"], false);
    s.connect("本机");
    const pack = s.boot();
    await pack.tick();
    const page = pack.page.show(dayKey(s.yesterday));
    expect(page).toHaveProperty("report");
    expect(JSON.stringify(page)).not.toMatch(/已经上线|全都完成了/);
    expect(JSON.stringify(page.report.pending)).toContain("构建失败");
    expect(JSON.stringify(page.report.pending)).toContain("核对库存");
  }
});

test("旧日报不必重新发给帮手，隐藏会话的首问、剪贴板与残缺引用，保留失败", async () => {
  const s = setup();
  mkdirSync(join(s.dir, "daily"));
  const db = new Database(join(s.dir, "daily/daily.db"), { create: true });
  db.run("create table entries(day text, item text, fingerprint text, project text, line text, primary key(day,item))");
  db.query("insert into entries values(?,?,?,?,?)").run("2025-12-01", "session:本机:codex:old", "old", "网站",
    "Codex · # Files mentioned by the user: ## codex-clipboard-13.png — 导出失败，未上线。<oai-mem-…_entries> <rollout_ids>abc</rollout_ids>");
  db.close();
  const pack = s.boot();
  await pack.tick();
  const page = pack.page.show("2025-12-01");
  expect(JSON.stringify(page)).not.toMatch(/clipboard|rollout|oai-mem/);
  expect(JSON.stringify(page.report.pending)).toContain("未上线");
  expect(s.sent).toHaveLength(0);
});

test("迟到的电脑补进当天，已有进展仍能看到，不重发离线会话；待确认保留真机验证条件", async () => {
  const s = setup(rows => [
    { title: "当天进展", lead: "", ids: [0] },
    ...rows.map(({ id, result }) => result.includes("真机")
      ? { kind: "pending", label: "客户端", ids: [id], text: "测试环境已更新，还没在真机上验证。" }
      : { kind: "progress", label: "网站", ids: [id], text: result }),
  ]);
  s.session("本机", "网站", "codex", "a", s.yesterday, ["修首页", "首页已修好"]);
  s.session("另一台", "客户端", "claude", "b", s.yesterday, ["发布", "测试环境已更新，真机还没验证。"]);
  s.connect("本机");
  const pack = s.boot();
  await pack.tick();
  s.connect("另一台");
  s.set(atHour(s.yesterday, 14, 1));
  await pack.tick();
  const { report } = pack.page.show(dayKey(s.yesterday));
  expect(report.progress.map(p => p.text)).toContain("首页已修好");
  expect(report.pending.map(p => p.text)).toContain("测试环境已更新，还没在真机上验证。");
  expect(s.sent[1]).not.toContain("首页已修好");
});

test("帮手临时不可用时明细可读，五分钟后补出摘要，不重复归档", async () => {
  let tries = 0;
  const s = setup(() => {
    if (++tries === 1) throw new Error("离线");
    return [{ title: "报表已导出", lead: "", ids: [0] }, { kind: "progress", label: "网站", text: "导出成功", ids: [0] }];
  });
  s.session("本机", "网站", "codex", "demo", s.yesterday, ["查报表", "导出成功"]);
  s.connect("本机");
  const pack = s.boot();
  await pack.tick();
  const revision = pack.page.view().revision;
  expect(pack.page.show(dayKey(s.yesterday)).report.progress[0].text).toBe("导出成功");
  s.set(atHour(s.yesterday, 12, 1) + 6 * MINUTE);
  await pack.tick();
  expect(pack.page.show(dayKey(s.yesterday)).report.title).toBe("报表已导出");
  expect(pack.page.show(dayKey(s.yesterday)).groups[0].lines).toHaveLength(1);
  expect(pack.page.view().revision).toBeGreaterThan(revision);
});

test("标题混淆部署环境时舍弃标题，保留有依据的整日归纳，已恢复的测试不进待确认", async () => {
  const s = setup(rows => {
    const local = rows.find(row => row.result.includes("重跑"))!.id;
    const other = rows.find(row => row.result.includes("没部署"))!.id;
    return [
      { title: "两台机器都已部署", lead: "都更新了", ids: [local, other] },
      { kind: "progress", label: "网页", text: "本机页面已更新。", ids: [local] },
      { kind: "pending", label: "远端", text: "提醒功能还没部署。", ids: [other] },
    ];
  });
  s.session("本机", "网站", "codex", "a", s.yesterday, ["部署", "本机页面已更新。1 项测试失败后单独重跑通过。"]);
  s.session("本机", "网站", "claude", "b", s.yesterday, ["提醒", "提醒功能还没部署。"]);
  s.connect("本机");
  const pack = s.boot();
  await pack.tick();
  const { report } = pack.page.show(dayKey(s.yesterday));
  expect(report.title).not.toContain("两台机器");
  expect(report.lead).not.toContain("都更新了");
  expect(report.progress).toEqual([{ label: "网页", text: "本机页面已更新。" }]);
  expect(report.pending).toEqual([{ label: "远端", text: "提醒功能还没部署。" }]);
});

test("重启时补写空摘要，不覆盖有效摘要，也不重复写当天明细", async () => {
  const s = setup(() => [{ title: "导出完成", lead: "可下载", ids: [0] },
    { kind: "progress", label: "网站", text: "报表已导出", ids: [0] }]);
  s.session("本机", "网站", "codex", "demo", s.yesterday, ["查报表", "导出成功"]);
  s.connect("本机");
  const pack = s.boot();
  await pack.tick();
  pack.close();
  const db = new Database(join(s.dir, "daily/daily.db"));
  db.run("update digests set body=null");
  db.close();
  const next = s.boot();
  await next.tick();
  const page = next.page.show(dayKey(s.yesterday));
  expect(page.report.title).toBe("导出完成");
  expect(page.groups[0].lines).toHaveLength(1);
  next.close();
  await s.boot().tick();
  expect(s.sent).toHaveLength(2);
});

test("补入旧记录时不在摘要拼接截断片段，部署限制和原明细保留", async () => {
  const s = setup(() => [{ title: "网站入口已更新", lead: "", ids: [0] },
    { kind: "progress", label: "首页", text: "入口已更新。", ids: [0] }]);
  const pad = "过程记录".repeat(36);
  s.session("本机", "网站", "codex", "a", s.yesterday, ["改入口", "入口已更新"]);
  s.connect("本机");
  const pack = s.boot();
  await pack.tick();
  pack.close();
  const db = new Database(join(s.dir, "daily/daily.db"));
  const insert = db.query("insert into entries values(?,?,?,?,?)");
  insert.run(dayKey(s.yesterday), "session:旧机:codex:x", "x", "网站", "Codex · 看看 — " + pad + "…还有一段");
  insert.run(dayKey(s.yesterday), "session:旧机:claude:y", "y", "网站", "Claude · 定时 — 已推送。" + pad + "…提醒还没部署，远端仍是旧版。接下来…要更新吗？");
  db.run("update digests set body=null");
  db.close();
  const again = s.boot();
  await again.tick();
  const { report, groups } = again.page.show(dayKey(s.yesterday));
  expect(report.progress).toEqual([{ label: "首页", text: "入口已更新。" }]);
  expect(report.pending).toEqual([{ label: "网站", text: "提醒还没部署，远端仍是旧版。" }]);
  expect(JSON.stringify(groups)).toContain("还有一段");
});
