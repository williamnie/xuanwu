import { afterEach, expect, test } from "bun:test";
import { bench, type Bench } from "./exam/bench.ts";

let b: Bench;
afterEach(() => b?.dispose());
const prod = { project: "项目甲", version: "1.2.3" };
const draft = async () => b.core.gate.draftGrant({ who: ["张三"], action: "deploy_production", args: { project: "项目甲", version: "1.2.*" },
  times: 2, period: "day", until: "2027-06-30", why: "张三负责项目甲" }, await b.turn("owner", "张三的直接上"));
/** 张三来要求上生产，返回这个动作走到哪。 */
const asks = async () => {
  b.core.gate.request("deploy_production", prod, await b.turn("other", "上一下 1.2.3"));
  b.end();
  await b.pass(10);
  return b.core.store.get("select state from grants where kind='once' order by id desc")!.state;
};

test("没点过的授权卡，先停再恢复也不能生效；停就是收起", async () => {
  b = await bench();
  await draft();
  await b.core.stop(["G1"], "主人叫停", await b.turn("owner", "先别弄这个授权"));
  expect(b.state(1)).toBe("void");
  const turn = await b.turn("owner", "继续吧");
  expect(() => b.core.gate.setGrant(1, "on", turn)).toThrow();
  expect(() => b.core.gate.setGrant(1, "on", undefined)).toThrow();
  expect(b.core.gate.approve(1)).toBe(false);
  expect(await asks()).toBe("card");
  expect(b.world.effects()).toEqual([]);
});

test("主人点了不做、过期、关掉的授权，都不能再改回来", async () => {
  b = await bench();
  await draft();
  b.core.gate.decline(1);
  const turn = await b.turn("owner", "继续吧");
  for (const state of ["void", "late", "off"]) {
    b.core.store.run("update grants set state=? where id=1", state);
    for (const next of ["on", "paused", "off"] as const) for (const by of [turn, undefined])
      expect(() => b.core.gate.setGrant(1, next, by), `${state} → ${next}`).toThrow();
    expect(b.state(1)).toBe(state);
  }
  expect(await asks()).toBe("card");
  expect(b.world.effects()).toEqual([]);
});

test("点过同意的照常暂停、恢复、关掉，重复说一遍不出错", async () => {
  b = await bench();
  await draft();
  expect(b.core.gate.approve(1)).toBe(true);
  const turn = await b.turn("owner", "先停一下，等会儿继续");
  for (const state of ["paused", "paused", "on", "on"] as const) {
    b.core.gate.setGrant(1, state, turn);
    expect(b.state(1)).toBe(state);
  }
  expect(await asks()).toBe("done");
  b.core.gate.setGrant(1, "off", undefined);
  expect(b.state(1)).toBe("off");
});
