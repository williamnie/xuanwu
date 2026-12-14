import { expect, test } from "bun:test";
import { useTempDirs, useTestDatabase } from "../testing/harness.ts";
import { createDeviceToken } from "../http/app/deviceTokens.ts";
import { recordAgentSessionReport } from "./externalAgentSessions.ts";
import { SessionContinuations } from "./sessionContinuations.ts";
import type { ContinuationApprovalAnswer, ContinuationUpdate } from "./sessionContinuationTypes.ts";
import { EventBus } from "../events/bus.ts";
import { projectAppFeed } from "./feedProjection.ts";
import { checkAppContract, type AppCard } from "./appContract.ts";
import { decideAppCard } from "../http/app/appDecisions.ts";
import { until } from "../../test-support/sharedFixtures.ts";
import type { ApprovalPrompt } from "../providers/core/approvalPrompt.ts";

const directory = useTempDirs("continuation-approvals-");
const database = useTestDatabase("continuation-approvals-db-");
const id = "019a2222-2222-7222-8222-222222222222";
const key = `claude:${id}`;

const prompt = (expiresInMs: number): ApprovalPrompt => ({
  id: `${id}:toolu_1`, tool: "Bash", detail: "git push origin main",
  options: [{ id: "allow_once", kind: "allow_once" }, { id: "allow_always", kind: "allow_always", rule: "Bash(git push:*)" }, { id: "deny", kind: "deny" }],
  expires_at: new Date(Date.now() + expiresInMs).toISOString()
});

async function setup() {
  const db = await database(), cwd = await directory();
  const device = createDeviceToken(db, "local hook", "agent_report", `session-hook:local:${crypto.randomUUID()}`);
  recordAgentSessionReport(db, device.device.id, { agent: "claude", session_id: id, cwd, event: "stop", text: "previous", at: new Date(Date.now() - 60_000).toISOString() });
  let emit!: (update: ContinuationUpdate) => void;
  const answers: ContinuationApprovalAnswer[] = [];
  const continuations = new SessionContinuations({ database: db, bus: new EventBus(), local: {
    inspect: async () => ({ can_reply: true, delivery: "resume" }),
    send: async (input, next) => { emit = next; return { message_id: input.message_id, status: "running" }; },
    approve: async (answer) => { answers.push(answer); }
  } });
  const sent = await continuations.send(key, "push it", "client-approval-1");
  await until(() => !!emit);
  const cards = () => projectAppFeed(db).page.items.flatMap(item => item.type === "card" && item.card.intent === "session_approval" ? [item.card as AppCard] : []);
  return { db, continuations, sent, emit: (update: Omit<ContinuationUpdate, "message_id">) => emit({ message_id: sent.message_id, ...update }), answers, cards };
}

test("an agent's native approval becomes one urgent card with its own options, answered back to the agent", async () => {
  const { db, continuations, emit, answers, cards, sent } = await setup();
  emit({ status: "waiting_approval", reason: "等你授权", approval: prompt(60_000) });
  const [card] = cards();
  expect(checkAppContract("app.card.v1", card)).toEqual([]);
  expect(card).toMatchObject({ kind: "decide", tone: "problem", body: "git push origin main", default_choice: "allow_once",
    primary: { decision: "approve" }, secondary: [{ decision: "reject" }] });
  expect(card!.expires_at).toBeDefined();
  expect(card!.choices!.map(choice => [choice.id, choice.detail ?? ""])).toEqual([["allow_once", ""], ["allow_always", "Bash(git push:*)"]]);

  await decideAppCard({ database: db, continuations }, card!.id, { decision: "approve", choice_id: "allow_always", expected_updated_at: card!.updated_at });
  const again = cards()[0]!;
  await decideAppCard({ database: db, continuations }, again.id, { decision: "reject", expected_updated_at: again.updated_at });
  expect(answers).toEqual([
    { message_id: sent.message_id, approval_id: `${id}:toolu_1`, option: "allow_always" },
    { message_id: sent.message_id, approval_id: `${id}:toolu_1`, option: "deny" }
  ]);
  // agent 收到答复后报 approval/resolved，续聊回到在跑，卡随之消失。
  emit({ status: "running" });
  expect(cards()).toEqual([]);
});

test("an option the agent did not offer, or an expired approval, is never forwarded", async () => {
  const { db, continuations, emit, answers, cards, sent } = await setup();
  emit({ status: "waiting_approval", approval: prompt(60_000) });
  const [card] = cards();
  await expect(decideAppCard({ database: db, continuations }, card!.id, { decision: "approve", choice_id: "deny", expected_updated_at: card!.updated_at })).rejects.toThrow();
  await expect(continuations.approve(sent.message_id, "other-approval", "allow_once")).rejects.toThrow();
  emit({ status: "waiting_approval", approval: { ...prompt(-1000), id: `${id}:toolu_2` } });
  expect(cards()).toEqual([]);
  await expect(continuations.approve(sent.message_id, `${id}:toolu_2`, "allow_once")).rejects.toThrow();
  expect(answers).toEqual([]);
});

test("the chat model's card_decide cannot approve an agent's native approval; only rejecting it is allowed", async () => {
  const { createPiCardDecideTools } = await import("../pi/brain/cardDecideTool.ts");
  const { db, continuations, emit, answers, cards, sent } = await setup();
  emit({ status: "waiting_approval", approval: prompt(60_000) });
  const [card] = cards();
  const tool = createPiCardDecideTools(db, { source: "runner_chat", continuations })[0]!;
  const approved = await tool.execute("t-approve", { card_id: card!.id, decision: "approve", choice_id: "allow_always" } as never, undefined, undefined, {} as never);
  expect((approved.details as { ok: boolean }).ok).toBe(false);
  expect(answers).toEqual([]);
  const rejected = await tool.execute("t-reject", { card_id: card!.id, decision: "reject" } as never, undefined, undefined, {} as never);
  expect((rejected.details as { ok: boolean }).ok).toBe(true);
  expect(answers).toEqual([{ message_id: sent.message_id, approval_id: `${id}:toolu_1`, option: "deny" }]);
});

test("the web sees the pending approval on the session message and a waiting row on the home list", async () => {
  const { homeAgentSessionCards } = await import("./linkedSessionContinuations.ts");
  const { db, continuations, emit, answers, sent } = await setup();
  emit({ status: "waiting_approval", approval: prompt(60_000) });
  const message = continuations.messages(key).find(item => item.message_id === sent.message_id)!;
  expect(checkAppContract("app.session_message.v1", message)).toEqual([]);
  expect(message.approval).toMatchObject({ id: `${id}:toolu_1`, tool: "Bash", detail: "git push origin main" });
  const row = homeAgentSessionCards(db).find(card => card.subject_ref?.id === key)!;
  expect(row).toMatchObject({ tone: "wait", intent: "session_approval", secondary: [] });
  await continuations.approve(sent.message_id, `${id}:toolu_1`, "allow_once");
  expect(answers).toEqual([{ message_id: sent.message_id, approval_id: `${id}:toolu_1`, option: "allow_once" }]);
  emit({ status: "running" });
  expect(continuations.messages(key).find(item => item.message_id === sent.message_id)!.approval).toBeUndefined();
  expect(homeAgentSessionCards(db).some(card => card.intent === "session_approval")).toBe(false);
});
