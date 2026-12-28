import { afterEach, expect, test } from "bun:test";
import { feedOf } from "./app/feed.ts";
import { bench, type Bench } from "./exam/bench.ts";
import { subjectsOf } from "./subjects.ts";
import { waitingCount } from "./web/homeRows.ts";
import { stateOf } from "./web/state.ts";

let lab: Bench | undefined;
afterEach(() => { lab?.dispose(); lab = undefined; });

test("同一事项下两张不同批准各自有效，网页和设备只数一件，答完为零", async () => {
  const { core, todo, turn } = lab = await bench();
  const id = todo(true, "交付导出服务");
  const turns = await turn("other", "两个环境都需要核对", { todo: id });
  for (const project of ["export-preview", "export-production"]) {
    core.gate.request("deploy_production", { project, version: "1.0.0" }, turns);
  }
  core.record("proactive", "两个环境都等你点头", "主动", turns);
  const desktop = () => stateOf(core, {
    real: true, asks: [], bare: false, browsers: [], skew: 0, forwarding: false, problem: null, devices: [],
    plugins: [], pages: [], spokeIn: null,
  });
  const expectWaiting = (n: number) => {
    expect(waitingCount(desktop())).toBe(n);
    expect(feedOf(core, 0).status.waiting).toBe(n);
    expect(subjectsOf(core).counts.waiting).toBe(n);
  };
  expectWaiting(1);
  const first = subjectsOf(core), row = first.rows.find(one => one.subjectKey === `todo:${id}`);
  expect(row?.pending).toHaveLength(2);
  const [one, other] = core.gate.open();
  expect(one.id).not.toBe(other.id);
  core.gate.decline(one.id);
  expectWaiting(1);
  const update = subjectsOf(core);
  expect(update.snapshotVersion).not.toBe(first.snapshotVersion);
  expect(update.rows.find(one => one.subjectKey === `todo:${id}`)?.pending).toHaveLength(1);
  core.gate.decline(other.id);
  expectWaiting(0);
});

test("已经在倒数的动作不计入待决事项", async () => {
  const { core, turn } = lab = await bench();
  core.gate.request("deploy_production", { project: "export", version: "1.0.0" }, await turn("owner", "把 export 1.0.0 上线"));
  expect(core.gate.open()).toHaveLength(1);
  expect(core.gate.open()[0].state).toBe("counting");
  expect(subjectsOf(core).counts.waiting).toBe(0);
  expect(feedOf(core, 0).status.waiting).toBe(0);
});

test("待回答的老问题排到第 101 条，也能从手机、网页和详情打开，列表仍按合同限 100 条", async () => {
  const { core, todo, clock } = lab = await bench();
  const id = todo(true, "该发给谁");
  core.store.run("update todos set next_kind='ask_owner',next_text='发给哪个团队？' where id=?", id);
  clock.set(clock.now() + 1000);
  for (let i = 0; i < 100; i++) core.todos.change("todo:new", "0", { op: "create", title: "后来记的事 " + i });
  const phone = feedOf(core, 0);
  expect(phone.status.waiting).toBe(1);
  expect(phone.items.some(one => one.type === "card" && one.card.intent === "subject_question" && one.card.headline === "该发给谁")).toBe(true);
  const web = stateOf(core, { real: true, asks: [], bare: false, browsers: [], skew: 0, forwarding: false,
    problem: null, devices: [], plugins: [], pages: [], spokeIn: null });
  expect(web.todos.find(one => one.ref === "T" + id)?.asking).toBe(true);
  expect(web.subjectQuestions?.[0].subjectKey).toBe(`todo:${id}:question`);
  const { readSubjects } = await import("./subjectRoutes.ts");
  const query = async (suffix: string) => await (await readSubjects(core, "subjects", new URL("http://localhost/api/subjects" + suffix),
    { actor: "fixture", current: () => true })).json();
  expect(await query("?key=todo:" + id)).toMatchObject({ row: { title: "该发给谁" } });
  expect((await query("") as { rows: unknown[] }).rows).toHaveLength(100);
});
