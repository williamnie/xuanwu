import { describe, expect, test } from "bun:test";
import type { RunnerDatabase } from "../../db/database.ts";
import { insertProject, useTestDatabase } from "../../testing/harness.ts";
import { createPiDispatchPlanTools } from "../brain/dispatchPlanTool.ts";
import { matterForEntity, pendingMatterEvents, readMatterView, setMatterStatus } from "./matterStore.ts";
import { createOwnerMatterTools, type OwnerTurnContext } from "./ownerMatterTools.ts";

const open = useTestDatabase("owner-matter-");
const ASK = "帮我把 xuanwu 的分拣提示词里那句「拿不准就不加」改得更明确，改完跑一下回放";
const turn = (userPrompt: string, id = "turn-1"): OwnerTurnContext => ({ source: "runner_chat", sourceTurn: { id, source: "runner_chat", userPrompt } });

async function run(tools: ReturnType<typeof createOwnerMatterTools>, name: string, input: unknown) {
  const result = await tools.find((tool) => tool.name === name)!.execute("t", input as never, undefined, undefined, undefined as never);
  return result.details as Record<string, any>;
}

function dispatch(db: RunnerDatabase, context: OwnerTurnContext, extra: Record<string, unknown> = {}) {
  return run(createPiDispatchPlanTools(db, context), "dispatch_start", {
    title: "分拣提示词措辞", body: "改 triagePrompt 里那句", project_id: "xuanwu", provider: "codex", acceptance: "回放无回退", ...extra
  });
}

describe("owner chat turns become matters", () => {
  test("dispatch opens a matter from the owner's words; later the owner amends it and the main pi is asked", async () => {
    const db = await open();
    insertProject(db, "xuanwu");
    const started = await dispatch(db, turn(ASK));
    expect(started.ok).toBe(true);
    const matterId = started.matter_id as number;
    expect(matterForEntity(db, "issue", started.issue_id)).toBe(matterId);
    expect(readMatterView(db, matterId)!.intents).toMatchObject([{ kind: "original", requester: "owner", raw_quote: ASK }]);

    setMatterStatus(db, matterId, "done");
    const tools = createOwnerMatterTools(db, turn("刚才那个分拣提示词的事，再顺便把英文版也改了", "turn-2"));
    expect((await run(tools, "matter_amend", { matter_id: matterId, quote: "把中文版删掉" })).ok).toBe(false);
    const amended = await run(tools, "matter_amend", { matter_id: matterId, quote: "再顺便把英文版也改了" });
    expect(amended.ok).toBe(true);
    const view = readMatterView(db, matterId)!;
    expect(view.status).toBe("open");
    expect(view.intents.map((intent) => intent.kind)).toEqual(["original", "owner_amendment"]);
    expect(pendingMatterEvents(db).map((event) => event.kind)).toContain("owner_amended");
    expect((await run(tools, "matter_list", {})).matters.map((item: { id: number }) => item.id)).toContain(matterId);
  });

  test("dispatch can continue a named matter; outside the owner's chat no matter is opened and amend is unavailable", async () => {
    const db = await open();
    insertProject(db, "xuanwu");
    const first = await dispatch(db, turn(ASK));
    const second = await dispatch(db, turn("接着上面那件，再补一个测试", "turn-3"), { matter_id: first.matter_id });
    expect(second.matter_id).toBe(first.matter_id);
    expect(matterForEntity(db, "issue", second.issue_id)).toBe(first.matter_id);

    const fromManager = await dispatch(db, { source: "manager_cycle", sourceTurn: { id: "x", userPrompt: ASK } });
    expect(fromManager.ok).toBe(true);
    expect(fromManager.matter_id).toBeUndefined();
    expect(createOwnerMatterTools(db, { source: "manager_cycle" })).toEqual([]);
  });

  test("a dispatch without a project is an errand in the built-in errands workspace and still becomes a matter", async () => {
    const db = await open();
    insertProject(db, "xuanwu");
    const started = await run(createPiDispatchPlanTools(db, turn("帮我查一下 Matter 灯泡支持哪些 CLI，整理成一张表")), "dispatch_start", {
      title: "查灯泡 CLI", body: "列出支持的 CLI 和协议", provider: "codex", acceptance: "有表格"
    });
    expect(started).toMatchObject({ ok: true, project_id: "errands" });
    const project = db.sqlite.query<{ cwd: string; auto_run: number }, []>("select cwd, auto_run from projects where id = 'errands'").get()!;
    expect(project.cwd.endsWith("/errands")).toBe(true);
    expect(project.auto_run).toBe(1);
    const issue = db.sqlite.query<{ description: string }, [number]>("select description from issues where id = ?").get(started.issue_id)!;
    expect(issue.description).toContain("不属于任何代码项目");
    expect(matterForEntity(db, "issue", started.issue_id)).toBe(started.matter_id);
    const again = await run(createPiDispatchPlanTools(db, turn("再查一下价格", "turn-9")), "dispatch_start", {
      title: "查价格", body: "价格", project_id: "", provider: "codex", acceptance: "有价格"
    });
    expect(again.project_id).toBe("errands");
  });
});
