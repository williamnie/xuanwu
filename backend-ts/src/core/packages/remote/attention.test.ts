import { afterEach, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { AttentionJudge } from "./attentionModel.ts";
import type { Heard } from "./ear.ts";
import { remotePackage } from "./remote.ts";

const MINUTE = 60_000;
const start = Date.parse("2027-01-11T12:00Z"), iso = (at: number) => new Date(at).toISOString();
const cleanup: (() => void)[] = [];
afterEach(() => { for (const close of cleanup.splice(0)) close(); });
const pause = () => Bun.sleep(5);
function lab(judge?: AttentionJudge, timeoutMs?: number) {
  const dir = mkdtempSync(join(tmpdir(), "xw-attention-"));
  let now = start, changes = 0;
  const row = { agent: "claude", id: "abc", cwd: "/demo", project: "项目", branch: "main", host: "本机", title: "旧标题",
    request: "本轮请帮我导出", said: "没有收件地址，暂时发不了。", promptAt: start + 100, stopAt: start + 1000, ended: false, busy: false };
  const rows: Heard[] = [row];
  function open() {
    const p = remotePackage({ dir, now: () => now, judge, attentionTimeoutMs: timeoutMs, pace: 60_000,
      sites: () => [{ name: "本机", id: "local", ask: async request => request.do === "list" ? structuredClone(rows) : null }] });
    p.open!({ changed: () => changes++ } as never);
    return p;
  }
  let pack = open();
  cleanup.push(() => { pack.close?.(); rmSync(dir, { recursive: true, force: true }); });
  now += 180_000;
  const list = async () => (await pack.page!.show!("") as { sessions: { asking: boolean }[] }).sessions;
  const cards = () => pack.phone!.cards(iso);
  const view = () => pack.page!.view() as { asking: number; sessionMarks: [string, number][] };
  return { row, rows, list, cards, view, get changes() { return changes; }, close: () => pack.close?.(),
    restart() { pack.close?.(); pack = open(); }, tick(ms = 0) { now += ms; pack.tick!(); },
    stored: () => readFileSync(join(dir, "book.json"), "utf8") };
}

test("最后一句没有问号也能进入待办。页面、设备和刷新共用一次判断，重启只读缓存，不存会话原文", async () => {
  const calls: string[][] = [], result = Promise.withResolvers<boolean>();
  const o = lab(async (request, reply) => { calls.push([request, reply]); return result.promise; });
  await Promise.all([o.list(), o.list()]);
  for (let i = 0; i < 8; i++) { o.cards(); o.tick(); o.view(); }
  expect(calls).toEqual([[o.row.request, o.row.said]]);
  expect(o.view().sessionMarks).toHaveLength(1);
  expect(o.view().asking).toBe(0);
  expect(o.cards()).toEqual([]);
  const initial = o.changes;
  result.resolve(true);
  await pause();
  expect(o.changes).toBeGreaterThan(initial);
  expect(o.cards()).toMatchObject([{ kind: "decide", tone: "wait" }]);
  expect(o.view().asking).toBe(1);
  expect(await o.list()).toMatchObject([{ asking: true }]);
  expect(o.stored()).not.toContain(o.row.request);
  expect(o.stored()).not.toContain(o.row.said);
  o.restart();
  await o.list();
  expect(o.cards()[0].kind).toBe("decide");
  expect(calls).toHaveLength(1);
});

test("帮手说不必打扰时，即使有问号也只通知。没有帮手不猜测，不回退到主脑", async () => {
  for (const judge of [undefined, async () => false]) {
    const o = lab(judge);
    o.row.said = "你确定吗？";
    await o.list();
    await pause();
    expect(o.cards()).toMatchObject([{ kind: "delivered" }]);
    expect(o.view()).toMatchObject({ asking: 0 });
    expect(o.view().sessionMarks).toHaveLength(1);
  }
});

test("失败后保留未读，退避重试而不每次刷新都调用，成功后恢复真正的求助", async () => {
  let calls = 0;
  const o = lab(async () => { if (++calls === 1) throw Error("暂时离线"); return true; });
  await o.list(); await pause();
  expect(o.view().sessionMarks).toHaveLength(1);
  expect(o.view().asking).toBe(0);
  for (let i = 0; i < 5; i++) { o.tick(); await o.list(); }
  expect(calls).toBe(1);
  o.tick(60_000); await pause();
  expect(calls).toBe(2);
  expect(o.cards()[0].kind).toBe("decide");
});

test("旧请求比新一轮晚返回、又继续说话或关闭插件，都不允许迟到结果污染待办", async () => {
  const first = Promise.withResolvers<boolean>(), later = Promise.withResolvers<boolean>();
  const signals: AbortSignal[] = [];
  const o = lab(async (_request, _reply, signal) => {
    signals.push(signal);
    return signals.length === 1 ? first.promise : signals.length === 2 ? false : later.promise;
  });
  await o.list();
  o.row.promptAt += 2000; o.row.stopAt += 2000;
  await o.list(); await pause();
  expect(signals).toHaveLength(2);
  first.resolve(true); await pause();
  expect(o.cards()[0].kind).toBe("delivered");
  o.row.said = "还缺一项资料";
  await o.list(); await pause();
  expect(signals).toHaveLength(3);
  o.row.promptAt = o.row.stopAt + 1;
  await o.list();
  expect(o.view().sessionMarks).toEqual([]);
  expect(signals[2].aborted).toBe(true);
  o.row.stopAt += 2000;
  await o.list(); await pause();
  o.close();
  const stored = o.stored(), changes = o.changes;
  later.resolve(true); await pause();
  expect(signals.at(-1)?.aborted).toBe(true);
  expect(o.stored()).toBe(stored);
  expect(o.changes).toBe(changes);
});

test("超时不阻塞页面，未完成、已结束或接入前的历史不送帮手", async () => {
  const signals: AbortSignal[] = [];
  const o = lab(async (_request, _reply, signal) => { signals.push(signal); return new Promise<boolean>(() => {}); }, 20);
  o.rows.push({ ...o.row, id: "old", promptAt: start - 5000, stopAt: start - 1000 },
    { ...o.row, id: "ended", ended: true }, { ...o.row, id: "busy", busy: true, promptAt: start + 2000 });
  await o.list();
  expect(signals).toHaveLength(1);
  await Bun.sleep(40);
  expect(signals[0].aborted).toBe(true);
  expect(o.view().asking).toBe(0);
  o.tick(60_000);
  await pause();
  expect(signals).toHaveLength(2);
});

test("节点暂时查不到再回来，不能绕开退避和三次重试上限", async () => {
  let calls = 0;
  const o = lab(async () => { calls++; throw Error("失败"); });
  await o.list();
  async function reconnect() {
    o.rows.length = 0;
    await o.list();
    o.rows.push(o.row);
    await o.list(); await pause();
  }
  await reconnect();
  expect(calls).toBe(1);
  for (let i = 0; i < 5; i++) { o.tick(10 * MINUTE); await reconnect(); }
  expect(calls).toBe(4);
  expect(o.view().sessionMarks).toHaveLength(1);
  expect(o.cards()).toEqual([]);
});

test("原插件升级首次启用帮手不把一天内的历史批量发走，原有真审批例外", async () => {
  const dir = mkdtempSync(join(tmpdir(), "xw-upgrade-"));
  const now = start + 60 * MINUTE;
  const heard = { agent: "codex", id: "one", cwd: "/demo", project: "项目", branch: "main", host: "本机", title: "历史",
    request: "上次做的事", said: "上次的回答", promptAt: start + 100, stopAt: start + 1000, ended: false };
  const note = { id: "previous", key: "codex:one", status: "completed", text: heard.request, said: heard.said, changed: start + 1001, heard };
  const approval = { ...note, id: "approval", key: "codex:two", status: "waiting_approval", heard: { ...heard, id: "two" } };
  await Bun.write(join(dir, "book.json"), JSON.stringify({ since: start, seen: {}, notes: [note, approval] }));
  let calls = 0;
  const remote = remotePackage({ dir, now: () => now, judge: async () => { calls++; return false; },
    sites: () => [{ name: "本机", ask: async request => request.do === "list" ? [heard, { ...heard, id: "three" }] : null }] });
  cleanup.push(() => { remote.close?.(); rmSync(dir, { recursive: true, force: true }); });
  await remote.page!.show!("");
  expect(calls).toBe(0);
  expect(remote.phone!.cards(iso).filter(c => c.kind === "decide")).toMatchObject([{ subject_ref: { id: "codex:two" } }]);
});

test("不同电脑的同名会话各判一次，旧节点缺少用户原话也不借用项目标题", async () => {
  const dir = mkdtempSync(join(tmpdir(), "xw-attention-sites-"));
  let now = start;
  const inputs: string[][] = [];
  const row = { agent: "codex", id: "abc", cwd: "/demo", project: "示例", branch: "main", host: "远端", title: "最早的提问",
    said: "给我目标地址后就能继续", promptAt: start + 1000, stopAt: start + 2000, ended: false };
  const remote = remotePackage({ dir, now: () => now,
    sites: () => ["local", "older"].map(id => ({ name: id, id, ask: async q => q.do === "list" ? [{ ...row, ...(id === "local" && { request: "只分析" }) }] : null })),
    judge: async (request, reply) => { inputs.push([request, reply]); return !request; } });
  cleanup.push(() => { remote.close?.(); rmSync(dir, { recursive: true, force: true }); });
  now += 3 * MINUTE;
  await remote.page!.show!("");
  await pause();
  expect(inputs).toEqual([["只分析", row.said], ["", row.said]]);
  expect(remote.phone!.cards(iso).map(card => card.kind)).toEqual(["delivered", "decide"]);
  expect(remote.page!.view()).toMatchObject({ asking: 1 });
  await remote.page!.show!("");
  expect(inputs).toHaveLength(2);
});

test("自动化明确静默时不问模型、不出卡、不记未读，下一轮和提到标记的普通回复照常分拣", async () => {
  const calls: string[] = [];
  const o = lab(async (_, reply) => { calls.push(reply); return true; });
  const heartbeat = `<heartbeat>
    <automation_id>automation-2</automation_id>
    <decision>DONT_NOTIFY</decision>
    <message>鱼缸灯已开启，并已回读确认。</message>
  </heartbeat>`;
  Object.assign(o.row, { agent: "codex", request: "", said: heartbeat });
  expect(await o.list()).toMatchObject([{ asking: false }]);
  await pause();
  expect(calls).toEqual([]);
  expect(o.cards()).toEqual([]);
  expect(o.view().sessionMarks).toEqual([]);
  for (const reply of [heartbeat.replace("DONT_NOTIFY", "NOTIFY"), "示例：" + heartbeat, "DONT_NOTIFY 的含义是什么？", "请确认重试。"]) {
    o.row.said = reply;
    o.row.stopAt++;
    await o.list(); await pause();
    expect(calls.at(-1)).toBe(reply);
    expect(o.cards()).toMatchObject([{ kind: "decide" }]);
    expect(o.view().sessionMarks).toHaveLength(1);
  }
  o.row.said = heartbeat;
  await o.list();
  expect(o.cards()).toEqual([]);
  expect(o.view().sessionMarks).toEqual([]);
  expect(calls).toHaveLength(4);
});

test("转发的静默回执优先于旧转录，未配帮手时也不发完成通知", async () => {
  const dir = mkdtempSync(join(tmpdir(), "xw-silent-"));
  const heard = { agent: "codex", id: "one", cwd: "/demo", project: "项目", branch: "main", host: "本机", title: "定时开灯",
    said: "之前的回复", promptAt: start + 100, stopAt: start + 1000, ended: false };
  const said = "<heartbeat><automation_id>light</automation_id><decision>DONT_NOTIFY</decision><message>成功</message></heartbeat>";
  const note = { id: "one", key: "codex:one", status: "completed", text: "开灯", said, changed: start + 1001, heard };
  await Bun.write(join(dir, "book.json"), JSON.stringify({ since: start, seen: {}, notes: [note] }));
  const remote = remotePackage({ dir, now: () => start + 180_000,
    sites: () => [{ name: "本机", ask: async () => [heard, { ...heard, id: "two", said }] }] });
  cleanup.push(() => { remote.close?.(); rmSync(dir, { recursive: true, force: true }); });
  await remote.page!.show!("");
  expect(remote.phone!.cards(iso)).toEqual([]);
  expect(remote.page!.view()).toMatchObject({ asking: 0, sessionMarks: [] });
});
