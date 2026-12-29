import { expect, test } from "bun:test";
import { chatKeys, modelOptions } from "./chatInput.ts";

function keyboard(menuOpen = false) {
  const actions: string[] = [];
  const keys = chatKeys(
    () => {
      if (menuOpen) actions.push("选人");
      return menuOpen;
    },
    () => actions.push("发送"),
  );
  function enter(change: Partial<KeyboardEvent> = {}) {
    let stopped = false;
    keys.down({
      key: "Enter", keyCode: 13, timeStamp: 100, ...change,
      preventDefault: () => { stopped = true; },
    } as KeyboardEvent);
    return stopped;
  }
  return { keys, enter, actions };
}

test("回车只发送一次，Shift+Enter 留给输入框换行", () => {
  const { enter, actions } = keyboard();
  expect(enter({ shiftKey: true })).toBe(false);
  expect(enter()).toBe(true);
  enter({ repeat: true });
  expect(actions).toEqual(["发送"]);
});

test("输入法确认中文不发送，也不抢选 @ 名单，松开后再按回车照常处理", () => {
  for (const open of [true, false]) {
    const { keys, enter, actions } = keyboard(open);
    enter({ isComposing: true });
    enter({ keyCode: 229 });
    keys.start();
    enter();
    keys.end({ timeStamp: 99 });
    enter(); // WebKit 可能先结束合成，再派发同一次回车。
    expect(actions).toEqual([]);
    keys.up();
    enter({ shiftKey: true });
    enter();
    expect(actions).toEqual([open ? "选人" : "发送"]);
  }
});

test("点选候选字没有 keyup，稍后正常回车也能发", () => {
  const { keys, enter, actions } = keyboard();
  keys.end({ timeStamp: 1 });
  enter();
  expect(actions).toEqual(["发送"]);
});

test("同名模型区分来源和按量付费，当前模型不在可选名单时仍显示", () => {
  const main = { provider: "openai", model: "same" };
  const choices = [{ provider: "openai-codex", model: "same" }, { provider: "key:test", model: "same" }];
  const keys = [{ provider: "test", name: "测试", hasKey: true, configured: true, model: "same" }];
  const options = modelOptions({ main, choices, keys });
  expect(options.find((o) => o.selected)).toMatchObject({ choice: main, disabled: true });
  expect(options.filter((o) => !o.disabled).map((o) => o.choice)).toEqual(choices);
  expect(options.find((o) => o.choice.provider === "key:test")?.label).toContain("测试 · 按量付费");
  const available = modelOptions({ main, choices: [...choices, main], keys });
  expect(available).toHaveLength(3);
  expect(available.filter((o) => o.selected).map((o) => o.label)).toEqual(["ChatGPT · same"]);
});
