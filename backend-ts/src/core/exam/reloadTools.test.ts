import { test, expect } from "bun:test";
import { fauxAssistantMessage as say, fauxToolCall as call } from "@earendil-works/pi-ai";
import { bench } from "./bench.ts";
import { fauxBrain } from "./faux.ts";
import {hold} from "../context/held.ts";
import { rig } from "./sim.ts";

test("R45 只给名字的模拟调用也要先走 SDK 查询，发现后仍按真实权限执行", async () => {
  const f = await fauxBrain([say([call("save_skill",{name:"笔记",when:"简写",steps:"一句话"})],{stopReason:"toolUse"}),say("好")]);
  const b = rig("2027-03-08T10:00",{calendar:[],nights:{},work:true},f.brain);
  try {
    await b.sim.owner("按之前的约定做");
    const calls = b.core().store.all("select status from journal where kind='call' order by id").map(r=>r.status);
    expect(calls).toEqual(["tool_search","save_skill"]);
    expect(b.core().skills.list().length).toBe(1);
    expect(f.left()).toBe(0);
  } finally { b.dispose(); }
});

test("取消超长消息只划掉主人搁置的输入，不能假装处理掉外部请求", async () => {
  const b = await bench();
  try {
    const { core } = b;
    for (const who of ["owner","other"] as const) {
      const id = core.inbox.put({who,name:"甲",channel:"测试",body:"很长"})!;
      core.inbox.take([id]); hold(core,[id],core.options.brain);
    }
    core.ownerSays("取消超长消息","网页","once");
    expect(core.store.all("select who from inbox where state='oversize'")).toEqual([{who:"other"}]);
    expect(core.inbox.ownerUnread()).toBe(false);
    expect(core.ownerSays("取消超长消息","网页","once")).toBeUndefined();
  } finally { b.dispose(); }
});
