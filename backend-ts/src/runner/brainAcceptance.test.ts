import { describe, expect, test } from "bun:test";
import type { RunnerDatabase } from "../db/database.ts";
import { getIssue } from "../db/repositories/issues.ts";
import { buildIssueCompletionCard } from "../domain/acceptance/completionCard.ts";
import { runMainPiOnce } from "../pi/matters/mainPi.ts";
import { addMatterIntent, createMatter, linkEntity, readMatterView } from "../pi/matters/matterStore.ts";
import { createMatterTools } from "../pi/matters/matterTools.ts";
import { applyPiAcceptanceDecision } from "./piAcceptanceApplication.ts";
import { runPiAcceptanceCoordinatorOnce } from "./piAcceptanceCoordinator.ts";
import { acceptance, completedIssue as coordinatorIssue, fixture as coordinatorFixture } from "./piAcceptanceCoordinatorTestFixtures.ts";
import { readIssueDecisionProjection, reviewHumanIssue } from "../domain/review/humanReview.ts";
import { completedIssue, ContinuingProvider, decision, fixture } from "./piAcceptanceApplicationTestFixtures.ts";

// v0.4.0 M2.8：验收只取证，结论交大脑（大纲 §5）。记着发起人原话的事，验收通过后 issue 等大脑下结论。全部为构造数据。
const WORDS = "合到 app-dev 部署 dev 看看";

async function heldIssue(db: RunnerDatabase, withIntent = true) {
  const issue = completedIssue(db, "核对三个分支");
  const matter = createMatter(db, { title: "孟浩三个分支", originKind: "inbox_proposal", projectId: "demo" });
  if (withIntent) addMatterIntent(db, { matterId: matter.id, kind: "original", requester: "dingtalk:mh", rawQuote: WORDS, sourceText: `三个分支都推了，${WORDS}` });
  linkEntity(db, { matterId: matter.id, entityType: "issue", entityId: issue.id, role: "execution" });
  const card = await buildIssueCompletionCard(db, issue.id);
  const after = await applyPiAcceptanceDecision({ database: db }, card, { ...decision("accept"), result_summary: "三个分支都已收到。" });
  return { issue, matter, after };
}
const call = (db: RunnerDatabase, name: string, input: unknown) =>
  createMatterTools(db, { source: "pi_main" }).find((tool) => tool.name === name)!.execute("t", input as never, undefined, undefined, undefined as never);

describe("验收只取证，结论交大脑", () => {
  test("验收通过后 issue 不直接完成，等大脑；大脑认可后才完成，事项按大脑的决定处理", async () => {
    const db = await fixture();
    const { issue, matter, after } = await heldIssue(db);
    expect(after.status).toBe("in_progress");
    const accepted = readMatterView(db, matter.id)!.events.find((event) => event.kind === "issue_accepted")!;
    expect(accepted.payload).toMatchObject({ awaiting_your_call: true, result_summary: "三个分支都已收到。" });
    let prompt = "";
    await runMainPiOnce(db, { immediate: true, decide: async (_db, input) => {
      prompt = input;
      await call(db, "matter_deliver", { matter_id: matter.id, mode: "brief", text: "三个分支都收到了。" });
    } });
    expect(prompt).toContain("awaiting_your_call");
    expect(getIssue(db, issue.id)!.status).toBe("done");
    expect(readMatterView(db, matter.id)!.status).not.toBe("done");
  });

  test("大脑判断没达到原话：原执行者在同一个会话里按大脑的要求接着改，不另建 issue", async () => {
    const db = await fixture();
    const { issue, matter } = await heldIssue(db);
    const provider = new ContinuingProvider();
    const before = db.sqlite.query<{ n: number }, []>("select count(*) n from issues").get()!.n;
    const instruction = "只核对了收到，还要合并到 app-dev 并部署 Dev。";
    await runMainPiOnce(db, { immediate: true, runtime: { providers: { codex: provider } }, decide: async () => {
      await call(db, "matter_redispatch", { matter_id: matter.id, instruction });
    } });
    expect(db.sqlite.query<{ n: number }, []>("select count(*) n from issues").get()!.n).toBe(before);
    expect(provider.inputs).toHaveLength(1);
    const reworkPrompt = provider.inputs[0]!.prompt;
    expect(reworkPrompt).toContain("还要合并到 app-dev 并部署 Dev");
    // 主大脑指令在续跑 prompt 中只应出现一次，不能在理由/未满足项/具体后续里重复贴三遍。
    expect(reworkPrompt.split(instruction).length - 1).toBe(1);
    expect(getIssue(db, issue.id)!.status).not.toBe("done");
  });

  test("大脑回合失败：兜底采纳验收结论，issue 完成，事项不结案", async () => {
    const db = await fixture();
    const { issue, matter } = await heldIssue(db);
    await runMainPiOnce(db, { immediate: true, decide: async () => { throw new Error("model down"); } });
    expect(getIssue(db, issue.id)!.status).toBe("done");
    expect(readMatterView(db, matter.id)!.status).not.toBe("done");
  });

  test("没有原话可对照的事也等大脑：大脑对照 issue 本身的要求下结论", async () => {
    const db = await fixture();
    const { issue, after } = await heldIssue(db, false);
    expect(after.status).toBe("in_progress");
    await runMainPiOnce(db, { immediate: true, decide: async () => undefined });
    expect(getIssue(db, issue.id)!.status).toBe("done");
  });

  test("主人自己在验收卡上点了接受：主人的结论直接生效", async () => {
    const db = await coordinatorFixture();
    const issue = coordinatorIssue(db, "主人亲自验收");
    await runPiAcceptanceCoordinatorOnce({ database: db, decideIssueAcceptance: async () => acceptance("needs_user", "acceptance") });
    const review = readIssueDecisionProjection(db, issue.id).request!;
    await reviewHumanIssue(db, issue.id, { action: "accept", review_request_id: review.id, review_revision: review.revision });
    await runPiAcceptanceCoordinatorOnce({ database: db, decideIssueAcceptance: async () => acceptance("accept") });
    expect(getIssue(db, issue.id)!.status).toBe("done");
  });
});
