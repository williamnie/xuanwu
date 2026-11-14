import { expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openDatabase } from "../db/database.ts";
import { installManagedSkill } from "./managedStore.ts";
import { buildSkillPromptContext } from "./promptContext.ts";

test("技能摘要在 300 字边界截断，禁用模型调用的技能仍被过滤", async () => {
  const stateDir = await mkdtemp(join(tmpdir(), "skill-prompt-limits-"));
  const db = await openDatabase({ stateDir });
  try {
    for (const length of [299, 300, 301, 1000]) {
      await installManagedSkill(stateDir, { id: `long-${length}`, scope: "instance", source: {
        kind: "inline", content: `---\nname: long-${length}\ndescription: ${"长".repeat(length)}\n---\nSynthetic fixture.\n`
      } });
    }
    await installManagedSkill(stateDir, { id: "manual-only", scope: "instance", source: {
      kind: "inline", content: "---\nname: manual-only\ndescription: Manual fixture.\ndisable-model-invocation: true\n---\nManual.\n"
    } });
    for (const promptProfile of ["chat", "manager_cycle"]) {
      const context = buildSkillPromptContext(db, { promptProfile });
      expect(context.audit.authorized_skill_ids).toHaveLength(5);
      expect(context.audit.injected_skill_ids).toHaveLength(4);
      expect(context.promptSection).not.toContain("manual-only");
      for (const skill of context.audit.injected_skills) {
        const length = Number(skill.id.slice(5));
        const expected = length > 300 ? `${"长".repeat(300)}…` : "长".repeat(length);
        expect(skill.summary).toBe(expected);
        expect(skill.description).toBe(expected);
        expect(skill.trigger_rules).toBe(expected);
        expect(context.promptSection).toContain(expected);
      }
      expect(context.promptSection).not.toContain("长".repeat(301));
      expect(context.audit.omitted_skill_count).toBe(0);
    }
  } finally {
    db.close();
    await rm(stateDir, { recursive: true, force: true });
  }
});
