import { expect, test } from "bun:test";
import type { RunnerDatabase } from "../../db/database.ts";
import { useTestDatabase } from "../../testing/harness.ts";
import { runMatterSessions } from "./matterSession.ts";
import { readMatterView } from "./matterStore.ts";
import { createMatterTools } from "./matterTools.ts";
import { createOwnerMatterTools, type OwnerTurnContext } from "./ownerMatterTools.ts";

// v0.4.0 M2.8：主人交代的事在后台做完（大纲 M2「主 Pi 带工具在后台做完，结果交付到对应 Matter」）。全部为构造数据。
const open = useTestDatabase("matter-take-on-");
const ASK = "帮我查一下 M5 Mac mini 和 M5 Pro Mac mini 的价格差多少，周末再看";
const owner = (userPrompt: string): OwnerTurnContext => ({ source: "runner_chat", sourceTurn: { id: "turn-1", source: "runner_chat", userPrompt } });

async function takeOn(db: RunnerDatabase, context: OwnerTurnContext) {
  const tool = createOwnerMatterTools(db, context).find((item) => item.name === "matter_take_on")!;
  return (await tool.execute("t", { title: "Mac mini 比价", instruction: "两款的官网价和差价" } as never, undefined, undefined, undefined as never)).details as Record<string, any>;
}
const call = (db: RunnerDatabase, name: string, input: unknown) =>
  createMatterTools(db, { source: "pi_main" }).find((tool) => tool.name === name)!.execute("t", input as never, undefined, undefined, undefined as never);

test("主人交代的事记成事项（原话为意图），大脑在后台回合里做完、推送结果、结案", async () => {
  const db = await open();
  const taken = await takeOn(db, owner(ASK));
  expect(taken.ok).toBe(true);
  const matterId = taken.matter_id as number;
  expect(readMatterView(db, matterId)).toMatchObject({ status: "in_progress", intents: [{ kind: "original", requester: "owner", raw_quote: ASK }] });
  let prompt = "";
  const result = await runMatterSessions(db, {
    immediate: true,
    decide: async (_db, input) => {
      prompt = input;
      await call(db, "matter_deliver", { matter_id: matterId, mode: "push", text: "M5 Pro 款贵 4500 元。" });
      await call(db, "matter_close", { matter_id: matterId, summary: "已查到两款价格", evidence_refs: ["web:apple.com"], requirements: [{ asked: "比较两款价格", evidence: "官网价格页", met: true }] });
    }
  });
  expect(result).toMatchObject({ status: "ran", decided: 1, fallback: 0 });
  expect(prompt).toContain("两款的官网价和差价");
  expect(prompt).toContain(ASK);
  expect(readMatterView(db, matterId)!.status).toBe("done");
});

test("只有主人自己的对话能交代；大脑没做完时兜底进简报，说清没做完", async () => {
  const db = await open();
  expect(createOwnerMatterTools(db, { source: "pi_main" }).map((tool) => tool.name)).not.toContain("matter_take_on");
  expect((await takeOn(db, { source: "runner_chat", sourceTurn: { id: "t", source: "runner_chat", userPrompt: "" } })).ok).toBe(false);
  const { matter_id: matterId } = await takeOn(db, owner(ASK));
  expect(await runMatterSessions(db, { immediate: true, decide: async () => { throw new Error("model down"); } })).toMatchObject({ status: "failed", fallback: 1 });
  const delivered = readMatterView(db, matterId)!.events.find((event) => event.kind === "delivered")!;
  expect(delivered.payload).toMatchObject({ mode: "brief", actor: "fallback" });
  expect(String(delivered.payload.text)).toContain("Mac mini 比价");
});
