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
