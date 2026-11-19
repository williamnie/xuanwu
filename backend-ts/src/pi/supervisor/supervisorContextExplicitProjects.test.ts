import { describe, expect, test } from "bun:test";
import { type RunnerDatabase } from "../../db/database.ts";
import { resolveSupervisorContext, supervisorContextPrompt } from "./supervisorContextResolver.ts";
import { useTestDatabase } from "../../testing/harness.ts";

const openFixtureDatabase = useTestDatabase();

function resolve(db: RunnerDatabase, prompt: string) {
  return resolveSupervisorContext(db, { conversationID: "", prompt, source: "runner_chat" });
}

describe("explicit project mentions match whole words", () => {
  test("a longer name that only starts with a project id is not that project", async () => {
    const db = await openFixtureDatabase();
    insertProject(db, "xuanwu", "Xuanwu");
    insertProject(db, "xuanwu-d3117bf4", "xuanwu");
    // 线上 2026-11-19：用户说 xuanwu-playground（不存在的项目），旧逻辑把它当成提到了 xuanwu，判成两个同名项目有歧义。
    const resolution = resolve(db, "帮我在 xuanwu-playground 项目建一个 issue");
    expect(resolution.candidates.map((candidate) => candidate.project_id)).toEqual([]);
    expect(resolution.status).not.toBe("ambiguous");
  });

  test("still matches ids, names with separators, names next to Chinese text, and Chinese names", async () => {
    const db = await openFixtureDatabase();
    insertProject(db, "movo-web", "movo-web");
    insertProject(db, "sing-box-manager-gui", "sing-box-manager-gui");
    insertProject(db, "fuzhuang", "服装工作室");
    expect(resolve(db, "看看 movo-web 的构建").target.project_id).toBe("movo-web");
    expect(resolve(db, "看看 movo web 的构建").target.project_id).toBe("movo-web");
    expect(resolve(db, "看看movo-web项目").target.project_id).toBe("movo-web");
    expect(resolve(db, "sing_box_manager_gui 起不来").target.project_id).toBe("sing-box-manager-gui");
    expect(resolve(db, "服装工作室那边怎么样").target.project_id).toBe("fuzhuang");
  });

  test("an ambiguous match tells the model to resolve it, not to stop and ask a fixed question", async () => {
    const db = await openFixtureDatabase();
    insertProject(db, "xuanwu", "Xuanwu");
    insertProject(db, "xuanwu-d3117bf4", "xuanwu");
    const resolution = resolve(db, "xuanwu 还有几个 issue");
    expect(resolution.status).toBe("ambiguous");
    const prompt = supervisorContextPrompt(resolution);
    expect(prompt).not.toContain("Ask exactly clarification.question");
    expect(prompt).toContain("Do not mutate state against a guessed project");
    expect(prompt).toContain("project_list");
  });
});

function insertProject(db: RunnerDatabase, id: string, name: string): void {
  db.sqlite.run(
    `insert into projects (id, name, cwd, provider, sort_order, created_at, updated_at)
     values (?, ?, ?, 'codex', 1, ?, ?)`,
    [id, name, `/tmp/${id}`, "2026-01-01T00:00:00Z", "2026-01-01T00:00:00Z"]
  );
}
