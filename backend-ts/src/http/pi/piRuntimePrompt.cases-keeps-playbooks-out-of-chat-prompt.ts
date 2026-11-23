import { expect, test } from "bun:test";
import { ISSUE_PLANNING_POLICY } from "../../pi/issues/issuePlanningPolicy.ts";
import { createPlaybookTools } from "../../pi/tools/playbookTool.ts";
import { piChatPlaybook, PI_CHAT_PLAYBOOK_TOPICS } from "../../pi/runtime/chatPlaybooks.ts";
import type { TestFixture } from "./piRuntimePrompt.testFixture.ts";

export function registerKeepsPlaybooksOutOfChatPromptCases(testScope: TestFixture) {
  const { withRuntimePrompt } = testScope;
  test("keeps playbook bodies out of the per-turn chat prompt and lists them in an index", async () => {
      await withRuntimePrompt("playbook-index", (prompt) => {
        for (const marker of ["Work control tool workflow:", "Issue management workflow:", "Repo-aware issue proposal workflow:",
          "Compatibility prompt (temporary adapter", "Manual context trigger workflow:", "Direct local workspace workflow:",
          "MCP Capability Registry metadata:", ISSUE_PLANNING_POLICY]) {
          expect(prompt).not.toContain(marker);
        }
        expect(prompt).toContain("Call playbook_read with the topic before doing that kind of work");
        for (const topic of ["issue_planning", "issue_lifecycle", "work_control", "local_workspace", "skills"]) {
          expect(prompt).toContain(`- ${topic}: before`);
        }
        expect(prompt).toContain("Everyday tool rules:");
        expect(prompt).toContain("Automatic reusable memory policy");
      });
    });

  test("playbook_read returns the playbook body for each topic", async () => {
      const [tool] = createPlaybookTools();
      for (const topic of PI_CHAT_PLAYBOOK_TOPICS) {
        const result = await tool!.execute("read", { topic }, undefined, undefined, undefined as never);
        const text = result.content.map((block) => block.type === "text" ? block.text : "").join("");
        expect(text).toContain(piChatPlaybook(topic));
      }
      await expect(tool!.execute("read", { topic: "nope" }, undefined, undefined, undefined as never)).rejects.toThrow("unknown playbook");
    });

  test("the skills playbook carries the actions.json format, including issues", () => {
      const skills = piChatPlaybook("skills");
      for (const marker of ["xw.skill-actions.v1", "issues 是派给 coding agent 的任务", "派活时不起草回复", "target_skill_key", "Do not read Xuanwu's source code"]) {
        expect(skills).not.toContain("{issue.<id>}");
        expect(skills).toContain(marker);
      }
    });
}
