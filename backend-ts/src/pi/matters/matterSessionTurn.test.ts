import { expect, test } from "bun:test";
import { existsSync } from "node:fs";
import { dirname, join } from "node:path";
import { fauxAssistantMessage, fauxToolCall } from "@earendil-works/pi-ai/compat";
import type { RunnerDatabase } from "../../db/database.ts";
import { ensureDefaultPiAgent } from "../../db/defaultPiAgent.ts";
import { getPiAction, listPiActions } from "../../db/repositories/pi.ts";
import { resolvePiActionDecision } from "../../http/pi/piActionDecision.ts";
import { useFauxPi } from "../../testing/fauxPi.ts";
import { useTestDatabase } from "../../testing/harness.ts";
import { runBrainBackgroundTurn } from "../brain/brainTurn.ts";
import { runMatterSessions, type MatterDecide } from "./matterSession.ts";
import { matterConversationId, matterSession } from "./matterSessionStore.ts";
import { addMatterIntent, appendMatterEvent, createMatter, mergeMatters, pendingMatterEvents, readMatterView } from "./matterStore.ts";
import { createMatterTools, MATTER_TOOL_NAMES } from "./matterTools.ts";

// ADR-XW-0104：真的会话运行时 + 假模型，走一遍「提交 → 停下等批准 → 批准结果叫醒同一段会话 → 办完」。
const open = useTestDatabase("matter-session-turn-");
const fauxPi = useFauxPi("matter-session");
type SeenContext = { messages: Array<{ toolsAdded?: Array<{ name: string }> }> };
const toolNames = (context: SeenContext) => context.messages.flatMap((message) => message.toolsAdded ?? []).map((tool) => tool.name);

function takenOn(db: RunnerDatabase, title = "整理文件夹") {
  const matter = createMatter(db, { title, originKind: "owner_chat", status: "in_progress" });
  addMatterIntent(db, { matterId: matter.id, kind: "original", requester: "owner", rawQuote: "帮我建个文件夹", sourceText: "帮我建个文件夹" });
  appendMatterEvent(db, { matterId: matter.id, kind: "take_on", dedupeKey: `take_on:${matter.id}`, needsDecision: true, payload: { title, instruction: "建文件夹，然后告诉我" } });
  return matter.id;
}
const call = (db: RunnerDatabase, name: string, input: unknown) =>
  createMatterTools(db, { source: "pi_main" }).find((tool) => tool.name === name)!.execute("t", input as never, undefined, undefined, undefined as never);
const shell = (command: string) => fauxAssistantMessage([fauxToolCall("host_shell", { command, reason: "建文件夹" })], { stopReason: "toolUse" });

async function submitted() {
  const db = await open();
  ensureDefaultPiAgent(db);
  const faux = fauxPi(db);
  const id = takenOn(db);
  const target = join(dirname(db.path), "made-by-xuanwu");
  const seen: SeenContext[] = [];
  const reply = (make: () => ReturnType<typeof fauxAssistantMessage>) => (context: unknown) => { seen.push(structuredClone(context) as SeenContext); return make(); };
  faux.setResponses([reply(() => shell(`mkdir ${target}`)), reply(() => fauxAssistantMessage("等主人批准"))]);
  const first = await runMatterSessions(db);
  const action = listPiActions(db, {}).find((item) => item.action_type === "host.shell_exec")!;
  return { action, db, faux, first, id, reply, seen, target };
}

test("the matter tools reach the model, the turn stops at the approval, and the result wakes the same session exactly once", async () => {
  const { action, db, faux, first, id, reply, seen, target } = await submitted();
  expect(toolNames(seen[0]!)).toEqual(expect.arrayContaining([...MATTER_TOOL_NAMES, "host_shell"]));
  expect(first).toMatchObject({ status: "ran", decided: 0, fallback: 0, waiting: 1 });
  expect(action).toMatchObject({ status: "pending", conversation_id: matterConversationId(id) });
  expect(existsSync(target)).toBe(false);
  const file = matterSession(db, id).session_file;
  expect(existsSync(file)).toBe(true);
  // 还在等主人：事件留着不结，也不会空转。
  expect(pendingMatterEvents(db)).toHaveLength(1);
  expect((await runMatterSessions(db)).reason).toBe("idle");
  expect(seen).toHaveLength(2);

  await resolvePiActionDecision({ database: db }, { actionID: action.id, decision: "approve", actor: "user" });
  expect(getPiAction(db, action.id)!.status).toBe("completed");
  faux.setResponses([
    reply(() => fauxAssistantMessage([
      fauxToolCall("matter_deliver", { matter_id: id, mode: "push", text: "文件夹建好了。" }),
      fauxToolCall("matter_close", { matter_id: id, summary: "已建好", evidence_refs: [`action:${action.id}`], requirements: [{ asked: "建文件夹", evidence: "命令执行成功", met: true }] })
    ], { stopReason: "toolUse" })),
    // 汇报发出前的小判断用同一个模型（matterDeliveryCheck.ts）。
    () => fauxAssistantMessage('{"kind":"none","question":""}'),
    reply(() => fauxAssistantMessage("办完了"))
  ]);
  expect(await runMatterSessions(db)).toMatchObject({ status: "ran", decided: 2, fallback: 0, waiting: 0 });
  expect(matterSession(db, id).session_file).toBe(file);
  const resumed = JSON.stringify(seen[2]!.messages);
  expect(resumed).toContain(`mkdir ${target}`);
  expect(resumed).toContain("completed");
  expect(readMatterView(db, id)!.status).toBe("done");
  expect((await runMatterSessions(db)).reason).toBe("idle");
  expect(seen).toHaveLength(4);
});

test("a rejected action comes back as the owner's no, not as something to retry", async () => {
  const { action, db, faux, id, reply, seen, target } = await submitted();
  await resolvePiActionDecision({ database: db }, { actionID: action.id, decision: "reject", actor: "user" });
  faux.setResponses([
    reply(() => fauxAssistantMessage([fauxToolCall("matter_deliver", { matter_id: id, mode: "brief", text: "你没同意，先停在这里。" })], { stopReason: "toolUse" })),
    reply(() => fauxAssistantMessage("停下"))
  ]);
  expect(await runMatterSessions(db)).toMatchObject({ status: "ran", fallback: 0, waiting: 0 });
  expect(JSON.stringify(seen[2]!.messages)).toContain("declined_by_owner");
  expect(existsSync(target)).toBe(false);
});

test("an execution cut off by a restart is reported as interrupted instead of waiting forever", async () => {
  const { action, db, id } = await submitted();
  db.sqlite.run("update pi_actions set status = 'executing', updated_at = ? where id = ?", [new Date().toISOString(), action.id]);
  expect((await runMatterSessions(db)).reason).toBe("idle");
  db.sqlite.run("update pi_actions set updated_at = ? where id = ?", [new Date(Date.now() - 2 * 3_600_000).toISOString(), action.id]);
  let prompt = "";
  await runMatterSessions(db, { decide: async (_db, input) => { prompt = input; await call(db, "matter_deliver", { matter_id: id, mode: "push", text: "命令执行到一半断了，我重新查一下。" }); } });
  expect(prompt).toContain("interrupted");
});

test("a required tool that cannot be built fails the turn instead of running without it", async () => {
  const db = await open();
  ensureDefaultPiAgent(db);
  const faux = fauxPi(db);
  let called = false;
  faux.setResponses([() => { called = true; return fauxAssistantMessage("不该跑到这里"); }]);
  await expect(runBrainBackgroundTurn(db, { prompt: "x", purpose: "t", requiredTools: ["matter_close", "no_such_tool"] })).rejects.toThrow("no_such_tool");
  expect(called).toBe(false);
});

test("a turn that ends without a decision is reminded once in the same session before the fallback", async () => {
  const db = await open();
  const id = takenOn(db);
  const prompts: string[] = [];
  const decide: MatterDecide = async (_db, prompt, turn) => {
    expect(turn).toMatchObject({ matterId: id, conversationId: matterConversationId(id) });
    prompts.push(prompt);
    if (prompts.length === 2) await call(db, "matter_deliver", { matter_id: id, mode: "push", text: "做好了。" });
  };
  expect(await runMatterSessions(db, { decide })).toMatchObject({ decided: 1, fallback: 0 });
  expect(prompts).toHaveLength(2);
  expect(prompts[1]).toContain("没有用工具对这件事做出决定");
});

test("one matter runs one turn at a time, different matters do not wait for each other, and at most three run together", async () => {
  const db = await open();
  const ids = [1, 2, 3, 4].map((n) => takenOn(db, `事 ${n}`));
  let release!: () => void;
  const gate = new Promise<void>((resolve) => { release = resolve; });
  const started: number[] = [];
  const decide: MatterDecide = async (_db, _prompt, turn) => {
    started.push(turn.matterId);
    await gate;
    await call(db, "matter_deliver", { matter_id: turn.matterId, mode: "push", text: "好了" });
  };
  const running = runMatterSessions(db, { decide });
  await Bun.sleep(5);
  expect(started).toEqual(ids.slice(0, 3));
  expect((await runMatterSessions(db, { decide })).reason).toBe("busy");
  expect(started).toHaveLength(3);
  release();
  expect(await running).toMatchObject({ status: "ran", decided: 3 });
  expect(await runMatterSessions(db, { decide })).toMatchObject({ status: "ran", decided: 1 });
  expect(started).toEqual(ids);
});

test("the result follows a merged matter, and a finished matter is only annotated", async () => {
  const { action, db, id } = await submitted();
  const kept = createMatter(db, { title: "合并后的事", originKind: "owner_chat", status: "in_progress" });
  mergeMatters(db, id, kept.id);
  await resolvePiActionDecision({ database: db }, { actionID: action.id, decision: "approve", actor: "user" });
  let woken = 0;
  await runMatterSessions(db, { decide: async (_db, _prompt, turn) => {
    woken = turn.matterId;
    await call(db, "matter_deliver", { matter_id: turn.matterId, mode: "push", text: "好了" });
  } });
  expect(woken).toBe(kept.id);

  const second = await submitted();
  second.db.sqlite.run("update matters set status = 'dropped' where id = ?", [second.id]);
  await resolvePiActionDecision({ database: second.db }, { actionID: second.action.id, decision: "approve", actor: "user" });
  await runMatterSessions(second.db, { decide: async () => undefined });
  expect(readMatterView(second.db, second.id)!.events.find((event) => event.kind === "action_result")).toMatchObject({ needs_decision: false });
});

test("回合里合并事项后，新编号要等老回合收尾，不能同时再办同一条消息", async () => {
  const db = await open();
  const from = takenOn(db);
  const into = createMatter(db, { title: "同一件事", originKind: "owner_chat" }).id;
  const merged = Promise.withResolvers<void>(), hold = Promise.withResolvers<void>();
  const turns: number[] = [];
  const decide: MatterDecide = async (_db, _prompt, turn) => {
    turns.push(turn.matterId);
    if (turn.matterId === from) {
      await call(db, "matter_merge", { from, into, reason: "两张卡是同一件事" });
      merged.resolve();
      await hold.promise;
    }
    await call(db, "matter_deliver", { matter_id: into, mode: "brief", text: "完成了" });
  };
  const first = runMatterSessions(db, { decide });
  await merged.promise;
  try { expect(await runMatterSessions(db, { decide })).toMatchObject({ status: "skipped", reason: "busy" }); }
  finally { hold.resolve(); await first; }
  expect(turns).toEqual([from]);
  expect(readMatterView(db, into)!.events.filter(event => event.kind === "delivered")).toHaveLength(1);
  expect(pendingMatterEvents(db)).toEqual([]);
});

test("两边都还在办时合并要等一下，不能让两个回合同时处理同一件事", async () => {
  const db = await open(), from = takenOn(db), into = takenOn(db);
  const hold = Promise.withResolvers<void>();
  const first = runMatterSessions(db, { decide: async (_db, _prompt, turn) => {
    await hold.promise;
    await call(db, "matter_deliver", { matter_id: turn.matterId, mode: "brief", text: "已处理" });
  } });
  try { expect(() => mergeMatters(db, from, into)).toThrow(); }
  finally { hold.resolve(); await first; }
  expect(mergeMatters(db, from, into).id).toBe(into);
});

test("批准已执行，但结果还没送回时合并到已结事项，也要接着办", async () => {
  const { action, db, id } = await submitted();
  const kept = createMatter(db, { title: "已结案", originKind: "owner_chat", status: "done" });
  await resolvePiActionDecision({ database: db }, { actionID: action.id, decision: "approve", actor: "user" });
  await call(db, "matter_merge", { from: id, into: kept.id, reason: "同一件" });
  expect(readMatterView(db, kept.id)!.status).toBe("open");
  const seen: string[] = [];
  await runMatterSessions(db, { decide: async (_db, prompt, turn) => {
    seen.push(prompt);
    await call(db, "matter_deliver", { matter_id: turn.matterId, mode: "brief", text: "已核实" });
  } });
  expect(seen).toHaveLength(1);
  expect(seen[0]).toContain("completed");
});
