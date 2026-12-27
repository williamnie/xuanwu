import { afterEach, expect, test } from "bun:test";
import { bench, type Bench } from "../exam/bench.ts";
import type { Letter } from "../inbox.ts";
import { readSubjects, writeSubject } from "../subjectRoutes.ts";
import { buildTools } from "../tools.ts";

let lab: Bench | undefined;
afterEach(() => { lab?.dispose(); lab = undefined; });
const owner = { actor: "device:fixture", current: () => true };
const source = { key: "fixture:team", label: "假后端群", actors: [{ key: "engineer:42", label: "后端负责人" }] };
type Evidence = { sourceKey: string; sourceId: string; actorKey: string; objectKey: string; occurredAt: number; evidenceRef: string; text: string; targetVersion?: string };
type Frame = { sourceKey: string; records: Evidence[]; through: number | null; nextCursor: string | null; coverage: "complete" | "partial" | "unknown"; reason?: string };

async function open() {
  const checks: Array<{ cursor: string | null; through: number | null }> = [];
  let read = async (_input: { cursor: string | null; through: number | null; signal: AbortSignal }): Promise<Frame> =>
    ({ sourceKey: source.key, records: [], through: null, nextCursor: null, coverage: "unknown", reason: "fixture offline" });
  const b = lab = await bench({ packages: [{ id: "fixture", actions: [],
    watchSources: () => [{ ...source, read: input => { checks.push({ cursor: input.cursor, through: input.through }); return read(input); } }],
  }] });
  const tool = (name: string) => buildTools(b.core).find(one => one.name === name)!;
  async function use(name: string, args: object) {
    return (await tool(name).execute("test", args as never, undefined, undefined, undefined as never)).content[0] as { text: string };
  }
  const create = async (title: string, reportBy = b.clock.now() + 15 * 60_000) => {
    await b.turn("owner", `在假后端群确认两个接口字段，${title}。只起草，周五我自己发。`);
    const answer = await use("watch_followup", {
      title, waitingFor: "确认接口字段", sourceKeys: [source.key], objectKey: "api-v4", targetVersion: "B",
      criteria: [
        { id: "unit", label: "时间单位", actorKey: "engineer:42", accepted: ["时间单位确认为秒"] },
        { id: "count", label: "数量上限", actorKey: "engineer:42", accepted: ["数量上限确认为 10", "数量上限确认为 20"] },
      ],
      reportBy, finishWhen: "确认两项后交还草稿", ownerStep: { title: "把接口稿发给对方", day: "2027-03-12" },
      draftTemplate: "接口说明\n时间单位：{{unit}}\n数量上限：{{count}}",
    });
    b.end();
    expect(answer.text).toMatch(/T\d+/);
    return Number(/T(\d+)/.exec(answer.text)![1]);
  };
  const event = (id: string, text: string, more: Partial<Evidence> = {}): Evidence => ({
    sourceKey: source.key, sourceId: id, actorKey: "engineer:42", objectKey: "api-v4", occurredAt: b.clock.now(), evidenceRef: `群原信 ${id}`,
    text, targetVersion: "B", ...more,
  });
  const deliver = (message: Evidence) => b.core.deliver({
    who: "other", body: message.text, name: "假群成员", channel: "假后端群", key: `mail/${message.sourceId}`, keep: "保留给任务查证",
    observed: [message],
  } as Letter);
  const get = async (id: number) => (await readSubjects(b.core, "subjects", new URL(`http://localhost/api/subjects?view=watch&key=todo:${id}`), owner)).json();
  const check = (id: number, version: string, requestId: string) => writeSubject(b.core, { op: "checkNow", subjectKey: `todo:${id}`, version, requestId }, owner);
  return { b, use, create, event, deliver, get, check, checks, mock: (next: typeof read) => { read = next; } };
}

async function until(run: () => void) {
  const end = Date.now() + 4000;
  for (;;) {
    try { run(); return; }
    catch (error) { if (Date.now() >= end) throw error; await Bun.sleep(25); lab!.core.tick(); }
  }
}

test("同一封信可同时关联 41 件，猜测、旧版和同名他人不算确认", async () => {
  const { b, create, event, deliver, get } = await open();
  const oldest = await create("最早的接口稿");
  for (let i = 0; i < 40; i++) await create(`其他接口稿 ${i}`);
  deliver(event("guess", "我猜时间单位确认为秒"));
  deliver(event("old", "时间单位确认为秒", { targetVersion: "A" }));
  deliver(event("other", "时间单位确认为秒", { actorKey: "engineer:wrong" }));
  deliver(event("unit", "时间单位确认为秒"));
  deliver(event("unit", "时间单位确认为秒"));
  const first = await get(oldest);
  expect(first.confirmed.map((one: { criterion: string }) => one.criterion)).toEqual(["unit"]);
  expect(first.draft.text).toContain("数量上限：待确认");
  expect(first.draft.text).toContain("群原信 unit");
  expect(first.summary.waitingFor).toContain("数量上限");
  expect(b.core.store.get("select count(*) n from todo_events where applied_at is not null")!.n).toBe(41);
  expect(b.core.store.get("select count(*) n from inbox where key='mail/unit'")!.n).toBe(1);
  expect(b.core.store.get("select todo from inbox where key='mail/unit'")!.todo).toBeNull();
  expect(b.core.store.get("select count(*) n from grants")!.n).toBe(0);
});

test("补查缺页保留水位，实时与历史证据合并，按时报告未定项，草稿只交给主人", async () => {
  const { b, create, event, deliver, get, check, mock } = await open();
  const id = await create("接口说明");
  const first = event("unit", "时间单位确认为秒");
  let fail = true;
  mock(async ({ cursor }) => {
    if (cursor === "page-2" && fail) throw new Error("fixture timeout");
    return { sourceKey: source.key, records: cursor ? [event("count", "数量上限确认为 10")] : [first],
      through: cursor ? b.clock.now() : null, nextCursor: cursor ? null : "page-2", coverage: cursor ? "complete" : "partial" };
  });
  const before = await get(id);
  expect((await check(id, before.version, "manual-first")).status).toBe(200);
  await until(() => expect(b.core.store.get("select error,last_ok_at from todo_sources where todo=?", id)).toMatchObject({ error: expect.any(String), last_ok_at: null }));
  deliver(first);
  expect((await get(id)).confirmed).toHaveLength(1);
  await b.pass(15 * 60);
  expect(b.core.store.get("select text from conversation where channel='承诺报告'")!.text).toContain("数量上限");
  fail = false;
  const now = await get(id);
  expect((await check(id, now.version, "manual-second")).status).toBe(200);
  await until(() => expect(b.core.store.get("select who,day,owner_step from todos where id=?", id)).toMatchObject({ who: "owner", day: "2027-03-12", owner_step: expect.any(String) }));
  const after = await get(id);
  expect(after.confirmed).toHaveLength(2);
  expect(after.draft).toMatchObject({ waiting: [], text: expect.stringContaining("群原信 count") });
  expect(after.summary.lastSuccessAt).not.toBeNull();
  expect(b.core.store.get("select count(*) n from jobs")!.n).toBe(0);
  expect(b.core.store.get("select count(*) n from grants")!.n).toBe(0);
});

test("扫描中停掉一件事，晚回的证据不会让它继续，另一件照常收信", async () => {
  const { b, create, event, get, check, mock, deliver } = await open();
  const id = await create("随后停止"), other = await create("还在等的");
  const hold = Promise.withResolvers<Frame>();
  let aborted = false;
  mock(async ({ signal }) => { signal.addEventListener("abort", () => { aborted = true; }); return hold.promise; });
  expect((await check(id, (await get(id)).version, "stop-race")).status).toBe(200);
  await b.core.pressStop(`T${id}`);
  const message = event("unit", "时间单位确认为秒");
  hold.resolve({ sourceKey: source.key, records: [message], through: b.clock.now(), nextCursor: null, coverage: "complete" });
  deliver(message);
  await b.reboot();
  expect(aborted).toBe(true);
  expect((await get(id)).confirmed).toHaveLength(0);
  expect((await get(other)).confirmed).toHaveLength(1);
  expect(b.core.store.get("select state from todos where id=?", id)!.state).toBe("stopped");
});

test("草稿提前交回后出现冲突，收回交付步骤并恢复补查和原报告", async () => {
  const { b, create, event, deliver, get } = await open();
  const deadline = b.clock.now() + 30 * 60_000;
  const id = await create("待核实的接口稿", deadline);
  deliver(event("unit", "时间单位确认为秒"));
  deliver(event("count-10", "数量上限确认为 10"));
  const ready = await get(id);
  expect(ready.ownerStep).toMatchObject({ title: "把接口稿发给对方" });
  expect(ready.summary.reportBy).toBeNull();

  deliver(event("count-20", "数量上限确认为 20"));
  const disputed = await get(id);
  expect(disputed.ownerStep).toBeUndefined();
  expect(disputed.conflicts[0].alternatives.map((one: { ref: string }) => one.ref)).toEqual(["群原信 count-10", "群原信 count-20"]);
  expect(disputed.draft.text).toContain("数量上限：有冲突，待核实");
  expect(disputed.summary.reportBy).toBe(deadline);
  expect(disputed.summary.nextAt).toBeGreaterThan(b.clock.now());
  expect(disputed.summary.nextAt).toBeLessThan(deadline);

  await b.pass(30 * 60);
  const reports = b.core.store.all<{ text: string }>("select text from conversation where channel='承诺报告'");
  expect(reports).toHaveLength(1);
  expect(reports[0].text).toContain("数量上限：有冲突，待核实");
});

test("原报告时刻过后收到矛盾确认，马上告诉主人暂停使用已交回的草稿", async () => {
  const { b, create, event, deliver, get } = await open();
  const deadline = b.clock.now() + 15 * 60_000;
  const id = await create("已提早交回的接口稿", deadline);
  deliver(event("unit", "时间单位确认为秒"));
  deliver(event("count-10", "数量上限确认为 10"));
  await b.pass(16 * 60);
  deliver(event("count-20", "数量上限确认为 20"));
  deliver(event("count-20", "数量上限确认为 20"));
  const state = await get(id);
  expect(state.ownerStep).toBeUndefined();
  const alerts = b.core.store.all<{ text: string }>("select text from conversation where channel='跟进' and text like '%先别用%'");
  expect(alerts).toHaveLength(1);
  expect(alerts[0].text).toContain("数量上限");
  expect(state.summary.reportBy).toBeNull();
});

test("来源查不到且下一次补查会错过承诺，提前告诉主人一次，报告时间照旧", async () => {
  const { b, create, get, check } = await open();
  const deadline = b.clock.now() + 15 * 60_000;
  const id = await create("接口确认报告", deadline);
  const notices = () => b.core.store.all<{ text: string }>("select text from conversation where channel='跟进' and text like '%下次补查%'");
  await b.pass(10 * 60);
  await until(() => expect(notices()).toHaveLength(1));
  expect(notices()[0].text).toContain("假后端群");
  const before = await get(id);
  expect(before.summary.reportBy).toBe(deadline);
  expect(before.summary.nextAt).toBeGreaterThan(deadline);
  expect((await check(id, before.version, "recheck-unavailable")).status).toBe(200);
  await until(() => expect(b.core.store.get("select scan_no from todo_sources where todo=?", id)?.scan_no).toBe(2));
  await b.reboot();
  await b.pass(5 * 60);
  expect(notices()).toHaveLength(1);
  expect(b.core.store.all("select text from conversation where channel='承诺报告'")).toHaveLength(1);
});

test("补查第一页凑齐字段也要等后页核实，冲突时不先交回一份错误草稿", async () => {
  const { b, create, event, get, check, mock, checks } = await open();
  const id = await create("后页还有不同确认");
  const end = Promise.withResolvers<Frame>();
  mock(async ({ cursor }) => cursor ? end.promise : {
    sourceKey: source.key, records: [event("u", "时间单位确认为秒"), event("ten", "数量上限确认为 10")],
    through: null, nextCursor: "next", coverage: "partial",
  });
  await check(id, (await get(id)).version, "check-pages-order");
  await until(() => expect(checks.length).toBe(2));
  const premature = b.core.store.all("select text from conversation where text like '%草稿已整理%'");
  end.resolve({ sourceKey: source.key, records: [event("twenty", "数量上限确认为 20")],
    through: b.clock.now(), nextCursor: null, coverage: "complete" });
  await until(() => expect(b.core.store.get("select last_ok_at from todo_sources where todo=?", id)?.last_ok_at).toBe(b.clock.now()));
  expect(premature).toHaveLength(0);
  expect((await get(id)).conflicts).toHaveLength(1);
  expect(b.core.store.get("select who,state from todos where id=?", id)).toMatchObject({ who: "agent", state: "open" });
});
