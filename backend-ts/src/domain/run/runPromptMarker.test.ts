import { afterEach, expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { completionSession } from "../acceptance/completionCardSession.ts";
import { appendRunPromptMarker, promptRunID } from "./runPromptMarker.ts";

const roots: string[] = [];
afterEach(async () => { while (roots.length) await rm(roots.pop()!, { recursive: true, force: true }); });

const run = { id: "issue-1001-attempt-2", provider_session_id: "session", provider_turn_id: "sdk-result-uuid",
  git_base_revision: "", started_at: "2026-11-01T04:13:51Z", ended_at: "2026-11-01T04:15:46Z" } as never;

function claudeTurn(id: string, prompt: string) {
  // 与 Claude transcript 解析出的轮次同形：轮次 id 是用户消息 uuid，与 provider_turn_id 无关。
  return { id, items: [
    { id, type: "userMessage", content: [{ type: "input_text", text: prompt }] },
    { id: "toolu_1", type: "commandExecution", command: "bun test", exitCode: 0, aggregatedOutput: "3 pass" }
  ] };
}

test("marks a prompt once and reads back the last marker", () => {
  const marked = appendRunPromptMarker("继续处理 Issue #1001\n", "issue-1001-attempt-2");
  expect(marked).toBe("继续处理 Issue #1001\n\nXuanwu Run ID: issue-1001-attempt-2");
  expect(appendRunPromptMarker(marked, "issue-1001-attempt-2")).toBe(marked);
  // 新会话回退提示词内嵌旧提示词时，以最后一个标记为准。
  expect(promptRunID(`${marked}\n---\n${appendRunPromptMarker("新会话", "issue-1001-attempt-3")}`)).toBe("issue-1001-attempt-3");
  expect(promptRunID("prose mentioning Xuanwu Run ID: inline only")).toBe("");
  expect(appendRunPromptMarker("prompt", "")).toBe("prompt");
});

test("Claude session turn matches its Run by prompt marker even though turn ids never align", async () => {
  const long = `${"背景说明 ".repeat(2_000)}\n\nXuanwu Run ID: issue-1001-attempt-2`;
  const session = await completionSession("/nonexistent", run, { summary: { turns: [
    claudeTurn("d4fac48f", "first\n\nXuanwu Run ID: issue-1001-attempt-1"),
    claudeTurn("006840ab", long)
  ] } });
  expect(session).toMatchObject({ latest_turn_id: "006840ab", latest_turn_matches_run: true, current_git: null });
  expect(session.latest_turn_items[1]).toMatchObject({ command: "bun test", exit_code: 0 });
});

test("a later turn typed by a human or sent for another Run is still reported as newer", async () => {
  const repository = await mkdtemp(join(tmpdir(), "run-marker-"));
  roots.push(repository);
  Bun.spawnSync(["git", "init", "-q", repository]);
  for (const prompt of ["请再看一下这个文件", "继续\n\nXuanwu Run ID: issue-1001-attempt-3"]) {
    const session = await completionSession(repository, run, { summary: { turns: [
      claudeTurn("006840ab", "run\n\nXuanwu Run ID: issue-1001-attempt-2"),
      claudeTurn("9ed2be53", prompt)
    ] } });
    expect(session).toMatchObject({ latest_turn_id: "9ed2be53", latest_turn_matches_run: false });
  }
});
