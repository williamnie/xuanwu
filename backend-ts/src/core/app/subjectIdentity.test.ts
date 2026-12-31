import { afterEach, expect, test } from "bun:test";
import { checkAppContract } from "../../app/appContract.ts";
import { bench, type Bench } from "../exam/bench.ts";
import { linkMatter, matterKey, recordFacts } from "../matters/store.ts";
import { subjectsOf } from "../subjects.ts";
import { writeSubject } from "../subjectRoutes.ts";
import { feedOf } from "./feed.ts";

let b: Bench;
afterEach(() => b?.dispose());
const add = (matter: string, nativeId: string) => {
  const at = b.clock.now();
  recordFacts(b.core.store, [{ v: 1, kind: "chat", source: "fake", accountKey: "me", actorKey: "other", origin: "other",
    chatKey: "c", direction: "incoming", recipientKey: "me", text: "PRIVATE_MESSAGE", ref: "PRIVATE_REFERENCE",
    nativeId, revision: "1", occurredAt: at, receivedAt: at }], { matter: { id: matter, goal: "同名目标" } });
};
const bind = (matter: string, type: string, id: number) => linkMatter(b.core.store, matter, { type, entityId: String(id), role: "owner", fromRev: 1 });
const canonical = (id: string) => "matter:v1:" + matterKey(id).toString("hex");

test("R21/R29 同一事项的两次独立选择与后台工作只数一次；卡号和版本不替代审批，跨端只回答一次", async () => {
  b = await bench();
  const core = b.core;
  add("A", "one");
  const first = b.todo(true), second = b.todo(true), running = b.todo(true);
  for (const id of [first, second, running]) bind("A", "todo", id);
  core.store.run("update todos set next_kind='ask_owner',next_text='选择哪一种？',question_choices='[\"甲\",\"乙\"]' where id in (?,?)", first, second);
  const snap = subjectsOf(core);
  expect(snap.counts).toMatchObject({ waiting: 1, running: 0 });
  const decisions = snap.rows.flatMap(row => row.pending);
  expect(decisions).toHaveLength(2);
  expect(new Set(decisions.map(one => one.decisionId)).size).toBe(2);
  expect(checkAppContract("app.subjects.v1", snap)).toEqual([]);
  const [item] = decisions;
  expect(item.matterId).toBe(canonical("A"));
  expect(item.evidenceSummary).not.toContain("PRIVATE");
  const feed = feedOf(core, 0);
  expect(feed.status.waiting).toBe(1);
  expect(checkAppContract("app.feed_page.v1", feed)).toEqual([]);
  expect(feed.items.some(row => row.type === "card" && row.card.decisionId === item.decisionId &&
    row.card.matterId === item.matterId && row.card.basisVersion === item.basisVersion)).toBe(true);
  const reply = (actor: string, version: string) => writeSubject(core, { op: "answer", subjectKey: item.subjectKey, version,
    choiceId: item.choices![0].id, requestId: crypto.randomUUID() }, { actor, current: () => true });
  expect((await reply("web", item.basisVersion!)).status).toBe(409);
  const answers = await Promise.all([reply("web", item.version), reply("desktop", item.version)]);
  expect(answers.map(r => r.status).sort()).toEqual([200, 409]);
  expect(core.store.all("select * from inbox where who='owner'")).toHaveLength(1);
  expect(subjectsOf(core).rows.flatMap(row => row.pending)).toHaveLength(1);
  expect(subjectsOf(core).counts.waiting).toBe(1);
  expect(core.store.all("select * from grants")).toEqual([]);
});

test("R21 通过原信和回合找审批，补来新证据只更新依据，冲突关联不给编号，旧端仍能读", async () => {
  b = await bench();
  const { core } = b, turn = await b.turn("other", "发布服务");
  add("A", "one");
  bind("A", "inbox", turn.mails[0].id);
  core.gate.request("deploy_production", { project: "test", version: "1" }, turn);
  b.end();
  const read = () => subjectsOf(core).rows.flatMap(row => row.pending)[0];
  const one = read();
  expect(one.matterId).toBe(canonical("A"));
  expect(one.decisionId).toBe(one.cardId!);
  const card = feedOf(core, 0).items.find(entry => entry.type === "card" && entry.id === one.cardId);
  expect(card).toMatchObject({ card: { decisionId: one.cardId, matterId: one.matterId, basisVersion: one.basisVersion } });
  add("A", "two");
  expect(read()).toMatchObject({ decisionId: one.decisionId, version: one.version });
  expect(read().basisVersion).not.toBe(one.basisVersion);
  add("B", "three"); bind("B", "turn", turn.id);
  expect(read().matterId).toBeUndefined();
  expect(core.gate.open()[0].state).toBe("card");
  expect(checkAppContract("app.subjects.v1", subjectsOf(core))).toEqual([]);
});

test("R29 原卡只需内部诊断时不占待决定，换成别单交付不能隐藏", async () => {
  b = await bench();
  const { core } = b, issue = { id: 42, rev: 1, job: "J7", title: "检查", note: "诊断中", deliveryId: "d",
    updated: b.clock.now(), status: "needs_user", todo: null, bind: null };
  core.plug({ id: "board", actions: [], subjectIssues: () => [issue] } as never);
  const view = { deliveryId: "d", jobRef: "J7", issue: { id: 42, rev: 1 }, verdict: { diagnosis: { next: "diagnose" } } };
  Object.assign(core, { changes: { subjects: () => [], forJob: () => view, close() {} } });
  expect(subjectsOf(core).counts.waiting).toBe(0);
  view.verdict.diagnosis.next = "scope";
  expect(subjectsOf(core).counts.waiting).toBe(0);
  view.deliveryId = "other";
  expect(subjectsOf(core).counts.waiting).toBe(1);
});

test("R29 运行卡也能回到原事项，仅处理来自真实编号的绑定，不把旁观关系当归属", async () => {
  b = await bench();
  const { core } = b;
  add("A", "one");
  add("B", "two");
  bind("A", "job", 7);
  linkMatter(core.store, "B", { type: "job", entityId: "7", role: "observer", fromRev: 1 });
  linkMatter(core.store, "B", { type: "issue", entityId: "undefined", role: "owner", fromRev: 1 });
  core.store.insert("jobs", { id: 7, kind: "code", task: "工作", by_owner: 1, state: "running", started_at: b.clock.now() });
  const job = subjectsOf(core).rows.find(row => row.jobRef === "J7");
  expect(job?.matterId).toBe(canonical("A"));
  const item = feedOf(core, 0).items.find(one => one.type === "card" && one.id === "J7");
  expect(item).toMatchObject({ card: { matterId: canonical("A"), basisVersion: job!.basisVersion } });
  expect(item?.type === "card" && item.card.decisionId).toBeUndefined();
  core.store.run("update jobs set state='done' where id=7");
});

test("R21 英文客户端读取已核对和待核对的记录数时不混入中文", async () => {
  b = await bench({ language: "en" });
  const id = b.todo(false, "Check version");
  add("report", "check"); bind("report", "todo", id);
  const summary = () => subjectsOf(b.core).rows.find(row => row.todoId === id)?.evidenceSummary;
  expect(summary()).toContain("pending");
  b.core.store.run("update matters set decided_seq=last_seq");
  expect(summary()).toContain("reviewed");
});
