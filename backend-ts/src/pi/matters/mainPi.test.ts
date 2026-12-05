import { describe, expect, test } from "bun:test";
import type { RunnerDatabase } from "../../db/database.ts";
import { useTestDatabase } from "../../testing/harness.ts";
import { runMainPiOnce, type MainPiDecide } from "./mainPi.ts";
import { addMatterIntent, appendMatterEvent, createMatter, linkEntity, readMatterView } from "./matterStore.ts";
import { createMatterTools } from "./matterTools.ts";

const open = useTestDatabase("main-pi-");
const WORDS = "合到 app-dev 部署 dev 看看";

function setup(db: RunnerDatabase, at: Date) {
  const matter = createMatter(db, { title: "孟浩三个分支", originKind: "inbox_proposal", now: at });
  addMatterIntent(db, { matterId: matter.id, kind: "original", requester: "dingtalk:mh", rawQuote: WORDS, sourceText: `三个分支都推了，${WORDS}` });
  linkEntity(db, { matterId: matter.id, entityType: "pi_action_proposal", entityId: "draft-1", role: "draft" });
  appendMatterEvent(db, {
    matterId: matter.id, kind: "issue_accepted", dedupeKey: "issue:1216:accepted", needsDecision: true, now: at,
    payload: { issue_id: 1216, result_summary: "三个分支都已收到，尚未合并部署。" }
  });
  return matter;
}
const call = (db: RunnerDatabase, name: string, input: unknown) =>
  createMatterTools(db, { source: "pi_main" }).find((tool) => tool.name === name)!.execute("t1", input as never, undefined, undefined, undefined as never);

describe("main pi turn", () => {
  test("waits for the burst to settle unless woken immediately", async () => {
    const db = await open();
    const now = new Date();
    setup(db, now);
    expect((await runMainPiOnce(db, { now, decide: async () => undefined })).reason).toBe("debounce");
    expect((await runMainPiOnce(db, { now, immediate: true, decide: async () => undefined })).status).toBe("ran");
    expect((await runMainPiOnce(db, { now, immediate: true })).reason).toBe("idle");
  });

  test("a tool decision settles the event; the prompt carries the requester's words and the stale draft", async () => {
    const db = await open();
    const at = new Date(Date.now() - 60_000);
    const matter = setup(db, at);
    let seen = "";
    const decide: MainPiDecide = async (_db, prompt) => {
      seen = prompt;
      await call(db, "matter_set_status", { matter_id: matter.id, status: "in_progress", reason: "只核对了收到，还没合并部署" });
      await call(db, "draft_void", { draft_id: "draft-1", reason: "事实已变" }).catch(() => undefined);
    };
    expect(await runMainPiOnce(db, { decide })).toMatchObject({ status: "ran", decided: 1, fallback: 0 });
    expect(seen).toContain(WORDS);
    expect(seen).toContain("[STALE draft]");
    expect(readMatterView(db, matter.id)!.events.find((event) => event.kind === "issue_accepted")!.decision_outcome).toBe("decided");
  });

  test("no decision or a failed turn falls back to the brief without closing", async () => {
    for (const decide of [async () => undefined, async () => { throw new Error("model down"); }] as MainPiDecide[]) {
      const db = await open();
      const matter = setup(db, new Date(Date.now() - 60_000));
      const result = await runMainPiOnce(db, { decide });
      expect(result).toMatchObject({ decided: 0, fallback: 1 });
      const view = readMatterView(db, matter.id)!;
      expect(view.status).toBe("open");
      expect(view.events.find((event) => event.kind === "issue_accepted")!.decision_outcome).toBe("fallback");
      expect(view.events.find((event) => event.kind === "delivered")!.payload).toMatchObject({ mode: "brief", actor: "fallback", text: "三个分支都已收到，尚未合并部署。" });
      expect(view.links[0].stale_at).not.toBe("");
    }
  });

  test("close needs evidence and marks the matter done", async () => {
    const db = await open();
    const matter = setup(db, new Date(Date.now() - 60_000));
    await runMainPiOnce(db, {
      decide: async () => {
        await call(db, "matter_close", { matter_id: matter.id, summary: "三个提交已合入 app-dev 并部署 Dev", evidence_refs: ["issue:1217"] });
        await call(db, "matter_deliver", { matter_id: matter.id, mode: "brief", text: "孟浩的三个分支已合并部署到 Dev。" });
      }
    });
    expect(readMatterView(db, matter.id)).toMatchObject({ status: "done" });
  });
});
