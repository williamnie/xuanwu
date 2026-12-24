/** 主人叫停后台正办的事：回话之前先核对、先停下（ADR-XW-0104 §8，2026-12-23 #396）。模型的输出由测试给定。 */
import { describe, expect, test } from "bun:test";
import type { RunnerDatabase } from "../../db/database.ts";
import { getPiAction } from "../../db/repositories/pi/actions.ts";
import { insertIssue, insertProject } from "../../testing/harness.ts";
import { asked, call, noTurn, notices, turn, useMatterChat } from "../../testing/matterChat.ts";
import { createPendingPiAction } from "../actions/actionEngine.ts";
import { buildWorldDigest } from "../brain/worldDigest.ts";
import { matterConversationId } from "./matterSessionStore.ts";
import { createMatter, getMatter, linkEntity, ownerStopped } from "./matterStore.ts";
import { activeMatterWork } from "./matterWork.ts";
import { createOwnerMatterTools } from "./ownerMatterTools.ts";
import { settleOwnerStop, stopWhatOwnerCalledOff, type OwnerSaid } from "./ownerStopCheck.ts";

const open = useMatterChat("owner-stop-");
const SAID = "你不用再查这个了";
const submit = (db: RunnerDatabase, conversationID: string, rationale = "列出压缩包里的文件") => (createPendingPiAction(db, { source: "pi_main", conversationID },
  { actionType: "host.shell_exec", payload: { command: "unzip -l a.zip" }, rationale }) as { action_id: string }).action_id;
const list = async (db: RunnerDatabase, query?: string) => {
  const tool = createOwnerMatterTools(db, { source: "runner_chat" }).find((item) => item.name === "matter_list")!;
  return (await tool.execute("t", { ...(query ? { query } : {}) } as never, undefined, undefined, undefined as never)).details as { matters: Array<Record<string, any>>; note?: string };
};

const stopNow = async (db: RunnerDatabase, id: number) => createOwnerMatterTools(db, { source: "runner_chat", sourceTurn: { id: "turn-1", userPrompt: SAID } })
  .find((item) => item.name === "matter_stop")!.execute("t", { matter_id: id, quote: SAID } as never, undefined, undefined, undefined as never);
/** 问一次；answer 是模型的输出，again 是没答成时回合之后再问的那次。reply 是代替回复的话，空的就是回复照常放行。 */
async function say(db: RunnerDatabase, answer: unknown, said = SAID, again: unknown = answer, conversationId = "xuanwu-mobile") {
  const seen: string[] = [];
  const input: OwnerSaid = { said, conversationId, turnId: "turn-1", chat: [{ from: "主人", text: "你刚刚好像是在查 alice 发来的消息" }] };
  const model = (output: unknown) => async (request: { userPrompt: string }) => {
    seen.push(request.userPrompt);
    if (output instanceof Error) throw output;
    return { model: "fake", output: typeof output === "string" ? output : JSON.stringify(output) };
  };
  const stop = await stopWhatOwnerCalledOff(db, input, model(answer));
  return { kind: stop.kind === "unsettled" ? stop.reason : stop.kind, note: "note" in stop ? stop.note : "", seen,
    settle: async () => stop.kind === "unsettled" ? settleOwnerStop(db, input, stop, model(again)) : "" };
}
const STOP = { quote: "不用再查这个了", scope: "whole", work: "w1" };

describe("what the owner can see and stop", () => {
  test("running, waiting for approval and queued work are all listed, in the digest and in matter_list, whatever the query", async () => {
    const db = await open();
    const id = asked(db);
    expect(activeMatterWork(db)).toMatchObject([{ matter_id: id, state: "queued" }]);
    await turn(db, async () => {
      expect(activeMatterWork(db)).toMatchObject([{ matter_id: id, state: "running" }]);
      expect(buildWorldDigest(db)).toContain(`matter:${id} 正在办`);
      submit(db, matterConversationId(id));
    });
    expect(activeMatterWork(db)).toMatchObject([{ matter_id: id, state: "waiting_approval", step: "列出压缩包里的文件" }]);
    expect(buildWorldDigest(db)).toContain("列出压缩包里的文件");
    for (const query of [undefined, "完全对不上的词"]) {
      expect((await list(db, query)).matters[0]).toMatchObject({ id, working_on_it_now: { state: "waiting_approval", approvals_waiting: 1 } });
    }
    await call(db, "matter_set_status", { matter_id: id, status: "dropped", reason: "x" }, "runner_chat");
    expect(activeMatterWork(db)).toEqual([]);
  });

  test("matter_list finds a matter from a few loose words, ranks it first, and never answers with a bare empty list", async () => {
    const db = await open();
    const { id } = createMatter(db, { title: "Alice 计划明早发送工作台打字机效果的样式", originKind: "commitment", status: "waiting_others" });
    createMatter(db, { title: "核对支付回调的签名", originKind: "direct_task", status: "in_progress" });
    expect((await list(db, "Alice 消息 样式 设计")).matters.map((matter) => matter.id)).toEqual([id]);
    expect((await list(db, "打字机的样式")).matters[0]!.id).toBe(id);
    const missed = await list(db, "zzz");
    expect(missed.matters).toHaveLength(2);
    expect(missed.note).toContain("nothing matched");
    const empty = await open();
    expect(await list(empty, "zzz")).toEqual({ matters: [] });
  });
});

describe("the owner calls something off", () => {
  test("it is stopped before the reply: the turn is aborted, its approval withdrawn, and the brain is told it is done", async () => {
    const db = await open();
    const id = asked(db);
    let action = "", note = "", aborted = false, prompt = "";
    await turn(db, async (_db, _prompt, current) => {
      action = submit(db, matterConversationId(id));
      const result = await say(db, STOP);
      note = result.note; prompt = result.seen[0]!;
      await Promise.resolve();
      aborted = current.signal!.aborted;
    });
    expect(aborted).toBe(true);
    expect(ownerStopped(db, id)).toBe(true);
    expect(getPiAction(db, action)!.status).toBe("rejected");
    expect(note).toContain("已经停掉了");
    expect(note).toContain(getMatter(db, id)!.title);
    expect(prompt).toContain("你刚刚好像是在查 alice 发来的消息");
    expect(prompt).toContain("列出压缩包里的文件");
    await noTurn(db);
  });

  test("a question the owner was asked today can be answered with \"never mind\"", async () => {
    const db = await open();
    const id = asked(db);
    await turn(db, async () => { await call(db, "matter_ask_user", { matter_id: id, question: "能不能给我线上地址，我好继续核对？" }); });
    const { note, seen } = await say(db, { quote: "不用了", scope: "whole", work: "w1" }, "不用了");
    expect(seen[0]).toContain("能不能给我线上地址");
    expect(note).toContain("已经停掉了");
    expect(ownerStopped(db, id)).toBe(true);
    expect(notices(db)).toHaveLength(1);
  });

  test("an approval submitted in this very chat is left alone, and the brain is told about it", async () => {
    const db = await open();
    asked(db);
    const mine = submit(db, "xuanwu-mobile");
    expect((await say(db, STOP)).note).toContain("card_decide");
    expect(getPiAction(db, mine)!.status).toBe("pending");
  });

  test("linked tasks still running: nothing is stopped, the brain is told, and the owner hears it unless they really were stopped", async () => {
    const db = await open();
    const id = asked(db);
    insertProject(db);
    const issue = insertIssue(db, { status: "in_progress" });
    linkEntity(db, { matterId: id, entityType: "issue", entityId: issue, role: "execution" });
    const said = await say(db, STOP);
    expect(said.kind).toBe("tasks_running");
    expect(said.note).toContain("还没有停");
    expect(ownerStopped(db, id)).toBe(false);
    expect(await said.settle()).toContain(`任务 #${issue} 还在跑`);
    db.sqlite.run("update issues set status = 'cancelled' where id = ?", [issue]);
    await stopNow(db, id);
    expect(await said.settle()).toBe("");
  });

  test("clearly calling one off without saying which: nothing is stopped, and unless the brain then stops one the program asks which", async () => {
    const db = await open();
    const id = asked(db);
    const said = await say(db, { ...STOP, work: "unsure" });
    expect(said.kind).toBe("which");
    expect(said.note).toContain("什么都没有停");
    expect(ownerStopped(db, id)).toBe(false);
    expect(await said.settle()).toContain("要停哪件");
    await stopNow(db, id);
    expect(await said.settle()).toBe("");
  });

  const CLEAR: Array<[string, unknown, string]> = [
    ["an ordinary question", { quote: "", scope: "", work: "" }, "你在干什么呢"],
    ["only one step", { ...STOP, scope: "part" }, SAID],
    ["something that is not on the list", { ...STOP, work: "none" }, SAID]
  ];
  test.each(CLEAR)("%s: stops nothing, adds nothing, holds nothing back", async (_name, answer, said) => {
    const db = await open();
    asked(db);
    expect(await say(db, answer, said)).toMatchObject({ kind: "none", note: "" });
    expect(activeMatterWork(db)).toHaveLength(1);
  });

  const UNUSABLE: Array<[string, unknown]> = [
    ["a matter it was never shown", { ...STOP, work: "w9" }],
    ["a matter number instead of the ref", { ...STOP, work: 1 }],
    ["no matter at all", { ...STOP, work: "" }],
    ["words the owner did not say", { ...STOP, quote: "都停掉吧" }],
    ["one stray character", { ...STOP, quote: "了" }],
    ["output that is not JSON", "好的，已经停了"],
    ["JSON of another shape", { ok: true }],
    ["a failed or slow model", new Error("timeout")]
  ];
  test.each(UNUSABLE)("an answer that cannot be used (%s) stops nothing and is not taken for \"not a stop\"", async (_name, answer) => {
    const db = await open();
    const id = asked(db);
    const said = await say(db, answer);
    expect(said).toMatchObject({ kind: "unchecked", note: "" });
    expect(ownerStopped(db, id)).toBe(false);
    expect(await said.settle()).toContain("什么都没有停");
    expect(ownerStopped(db, id)).toBe(false);
  });

  test("asked again after the turn: an ordinary message goes through, a stop is carried out", async () => {
    const db = await open();
    const id = asked(db);
    expect(await (await say(db, "?", "帮我看下天气", { quote: "", scope: "", work: "" })).settle()).toBe("");
    expect(ownerStopped(db, id)).toBe(false);
    expect(await (await say(db, "?", SAID, STOP)).settle()).toStartWith("停了：");
    expect(ownerStopped(db, id)).toBe(true);
  });

  test("with nothing going on the model is not asked at all", async () => {
    const db = await open();
    createMatter(db, { title: "等对方回复", originKind: "commitment", status: "waiting_others" });
    const old = createMatter(db, { title: "很久前问过", originKind: "commitment", status: "waiting_user" });
    db.sqlite.run("insert into matter_events (matter_id, kind, dedupe_key, payload_json, created_at) values (?, 'asked_user', 'q', '{\"question\":\"?\"}', '2026-01-01T00:00:00Z')", [old.id]);
    expect(await say(db, STOP)).toMatchObject({ kind: "none", seen: [] });
  });
});
