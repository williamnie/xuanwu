import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";

const source = readFileSync(new URL("web/pet.js", import.meta.url), "utf8");
const between = (first, last) => source.slice(source.indexOf(first), source.indexOf(last));

// 直接跑收件、气泡优先级和追鼠标逻辑。只替换原生窗口、绘制和定时器。
function pet() {
  const calls = [], elements = {}, timers = new Map();
  const go = { async call(name) { calls.push(name); return { arrived: true }; } };
  const $ = id => elements[id] ??= {
    value: "", dataset: {}, classList: {
      hidden: true, contains(name) { return !!this[name]; }, toggle(name, value) { this[name] = value; }, remove() {},
    },
  };
  const { state, onHubEvent } = new Function("go", "$", "timers", `
    const demo = false, drag = null, bubbleHover = false, nod = () => {}, renderUrgent = () => {};
    const setTimeout = (fn, ms) => { timers.set(fn, ms); return fn; }, clearTimeout = fn => timers.delete(fn);
    ${between("const SKINS =", "let dismissSaveTimer")}
    ${between("const isCountdown =", "function applySkin(")}
    ${between("const ATTENTION_FRESH_MS =", "function isUiQuiet(")}
    ${between("function render() {", "  if (mode !== \"none\") {")}
    }
    ${between("function flashNotice(", "let doneNoteTimer")}
    ${between("function isPendingReply(", "const errorText =")}
    return { state, onHubEvent };
  `)(go, $, timers);
  state.booted = true;
  state.conn.state = "online";
  const send = async item => {
    onHubEvent(JSON.stringify({ type: "feed.upsert", item }));
    await Bun.sleep(0);
  };
  const card = (id, overrides) => send({ type: "card", id, at: id, card: {
    id, kind: "delivered", tone: "done", headline: "缩小加载动画", body: "测试已通过。",
    subject_ref: { type: "agent_session", id }, ...overrides,
  } });
  function expire(ms) {
    const fn = [...timers].find(([, time]) => time === ms)?.[0];
    expect(fn).toBeFunction();
    timers.delete(fn);
    fn();
  }
  return { state, calls, send, card, expire, mode: () => $("bubble").dataset.mode };
}

test("会话完成只在原地显示，连续结果各留一条记录，最后一条自动消失，不关闭用户打开的面板", async () => {
  const { state, calls, card, expire, mode } = pet();
  await card("codex");
  await card("claude", { headline: "修复导出" });
  expect(calls).toEqual([]);
  expect(mode()).toBe("notice");
  expect(state.notice.title).toBe("修复导出");
  state.dockOpen = true;
  expire(8000);
  expect(mode()).toBe("none");
  expect(state.dockOpen).toBe(true);
  expect(state.noticeLog.map(one => one.title)).toEqual(["缩小加载动画", "修复导出"]);
});

test("会话没送到也只在原地提示失败，免打扰时不冒泡", async () => {
  const { state, calls, card, expire, mode } = pet();
  await card("codex", { tone: "problem", label: "Codex · 没送到", body: "未能连接原电脑" });
  expect(state.notice).toMatchObject({ ok: false, completed: false, body: "未能连接原电脑" });
  expect(state.notice.title).toContain("没送到");
  expire(8000);
  state.quiet = true;
  await card("claude");
  expect(mode()).toBe("none");
  expect(calls).toEqual([]);
});

test("同一会话再次结束也提示，重复收到同一结果不重弹", async () => {
  const { state, card, expire, mode } = pet();
  await card("codex", { updated_at: "2026-11-01T00:00:00Z" });
  expire(8000);
  await card("codex", { updated_at: "2026-11-01T00:00:00Z" });
  expect(mode()).toBe("none");
  await card("codex", { updated_at: "2026-11-01T00:02:00Z", body: "新一轮结果" });
  expect(state.notice?.body).toBe("新一轮结果");
});

test("交付、简报和普通聊天消息也不追鼠标", async () => {
  const { calls, send, card, expire, mode } = pet();
  await card("job", { subject_ref: { type: "work", id: "job" } });
  expire(8000);
  await send({ type: "brief", id: "daily", kind: "manual", body: "日报" });
  expire(15000);
  await send({ type: "message", role: "xuanwu", id: "message", text: "检查完成" });
  expect(mode()).toBe("reply");
  expect(calls).toEqual([]);
});

for (const approval of [false, true]) test(`完成提示不会挡住新来的${approval ? "授权" : "提问"}，桌宠仍会跑过来`, async () => {
  const { calls, card, mode } = pet();
  await card("done");
  calls.length = 0;
  await card("ask", { kind: "decide", tone: "wait", intent: approval ? "session_approval" : "subject_question" });
  expect(calls).toContain("StepTowardCursor");
  if (approval) expect(calls).toContain("Alert");
  else {
    expect(mode()).toBe("card");
    await card("another");
    expect(mode()).toBe("card");
  }
});
