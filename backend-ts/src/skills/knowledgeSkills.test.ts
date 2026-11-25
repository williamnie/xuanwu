// TD-8 B：知识型 / 可执行技能分类、知识型读取限制、注入上限。本机导入见 knowledgeSkillsLocalImport.test.ts。
// 所有数据都是构造的；不读真实 ~/.claude、~/.codex、~/.pi。
import { describe, expect, test } from "bun:test";
import { cp, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { getProject } from "../db/repositories/projects.ts";
import { triageSystemPrompt } from "../pi/inbox/triagePrompt.ts";
import { createSkillLibraryTools } from "../pi/tools/skillLibraryTools.ts";
import { resolveDefaultRepoRoot } from "../spikes/piSmokeSupport.ts";
import { listSkillLibrary, readLibrarySkillResource } from "./libraryService.ts";
import { installManagedSkill } from "./managedStore.ts";
import { buildSkillPromptContext } from "./promptContext.ts";
import { readSkillRegistry } from "./registry.ts";
import { skillMarkdown, useKnowledgeSkillFixture, writeTree } from "./knowledgeSkillsTestFixtures.ts";

const fixture = useKnowledgeSkillFixture();

describe("K1 分类与知识型读取限制", () => {
  test("kind 由是否有有效 runtime manifest 推导，列表接口返回 skill_kind", async () => {
    const { root, db, stateDir } = await fixture();
    const executable = join(root, "exec", "pi-domain-proposal");
    await cp(join(resolveDefaultRepoRoot(), "skills", "pi-domain-proposal"), executable, { recursive: true });
    const knowledge = join(root, "know", "plain-notes");
    await writeTree(knowledge, { "SKILL.md": skillMarkdown("plain-notes") });
    const registry = readSkillRegistry({ roots: [{ label: "exec", path: join(root, "exec") }, { label: "know", path: join(root, "know") }] });
    expect(registry.items.find(item => item.id === "pi-domain-proposal")?.skill_kind).toBe("executable");
    expect(registry.items.find(item => item.id === "plain-notes")?.skill_kind).toBe("knowledge");

    await installManagedSkill(stateDir, { id: "plain-notes", scope: "instance", source: { kind: "inline", content: skillMarkdown("plain-notes") } });
    const library = listSkillLibrary(db);
    expect(library.installed.find(item => item.id === "plain-notes")?.skill_kind).toBe("knowledge");
    expect(library.discovered.find(item => item.id === "plain-notes")?.skill_kind).toBe("knowledge");
  });

  test("知识型技能只能读目录内的文字文件：越界路径、脚本、非文字文件、隐藏文件、二进制内容都被拒", async () => {
    const { root, db, stateDir, project } = await fixture();
    const source = join(root, "source", "field-guide");
    await writeTree(source, {
      "SKILL.md": skillMarkdown("field-guide"),
      "references/guide.md": "GUIDE_MARKER",
      "notes.yaml": "kind: notes\n",
      "scripts/run.sh": "#!/bin/sh\necho hi\n",
      "diagram.png": new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
      "binary.txt": new Uint8Array([0xff, 0xfe, 0x00, 0x41]),
      ".hidden.md": "hidden"
    });
    await writeFile(join(root, "source", "outside.md"), "OUTSIDE");
    await installManagedSkill(stateDir, { id: "field-guide", scope: "project", project_id: project.id, source: { kind: "local", location: source } });

    expect((await readLibrarySkillResource(db, "field-guide", "references/guide.md", project)).content).toBe("GUIDE_MARKER");
    expect((await readLibrarySkillResource(db, "field-guide", "notes.yaml", project)).skill_kind).toBe("knowledge");
    for (const path of ["../outside.md", "../../../../etc/passwd", "references/../../outside.md"]) {
      await expect(readLibrarySkillResource(db, "field-guide", path, project)).rejects.toThrow("资源路径必须位于技能目录内");
    }
    for (const path of ["scripts/run.sh", "diagram.png", ".hidden.md"]) {
      await expect(readLibrarySkillResource(db, "field-guide", path, project)).rejects.toThrow("知识型技能只能读取");
    }
    await expect(readLibrarySkillResource(db, "field-guide", "binary.txt", project)).rejects.toThrow("二进制");

    const tools = createSkillLibraryTools(db, project, { source: "runner_chat" });
    const skillUse = tools.find(item => item.name === "skill_use")!;
    await expect(skillUse.execute("test", { id: "field-guide", file: "scripts/run.sh" }, undefined, undefined, undefined as never)).rejects.toThrow("知识型技能只能读取");
  });
});

describe("K2 注入上限", () => {
  async function installMany(stateDir: string, count: number) {
    for (let index = 1; index <= count; index++) {
      const id = `note-${String(index).padStart(2, "0")}`;
      await installManagedSkill(stateDir, { id, scope: "instance", source: { kind: "inline", content: skillMarkdown(id) } });
    }
  }

  test("对话注入全部 8 个已授权技能摘要", async () => {
    const { db, stateDir, project } = await fixture();
    await installMany(stateDir, 8);
    const context = buildSkillPromptContext(db, { promptProfile: "chat" });
    expect(context.audit.authorized_skill_ids).toHaveLength(8);
    expect(context.audit.injected_skill_ids).toEqual(["note-01", "note-02", "note-03", "note-04", "note-05", "note-06", "note-07", "note-08"]);
    expect(context.audit.omitted_skill_count).toBe(0);
    expect(context.promptSection).toContain("Synthetic note-08 guidance for tests.");
    expect(context.promptSection).toMatchSnapshot();

    const tools = createSkillLibraryTools(db, project, { source: "runner_chat" });
    const used = await tools.find(item => item.name === "skill_use")!.execute("test", { id: "note-07" }, undefined, undefined, undefined as never);
    expect((used.details as { content: string }).content).toContain("Synthetic note-07");
  });

  test("显式请求的 intent 排在前面；触发词匹配其次", async () => {
    const { db, stateDir, project } = await fixture();
    await installMany(stateDir, 8);
    db.sqlite.run("update projects set default_skill_policy_json=? where id=?", [JSON.stringify({ recommended: ["note-07"] }), project.id]);
    const withIntent = buildSkillPromptContext(db, { promptProfile: "chat", project: getProject(db, project.id)! });
    expect(withIntent.audit.injected_skill_ids[0]).toBe("note-07");
    expect(withIntent.audit.injected_skill_ids).toHaveLength(8);
    const withQuery = buildSkillPromptContext(db, { promptProfile: "chat", query: "please use note-06" });
    expect(withQuery.audit.injected_skill_ids[0]).toBe("note-06");
  });

  test("分拣、简报、通知改写不注入任何技能；分拣系统提示词里没有技能段", async () => {
    const { db, stateDir } = await fixture();
    await installMany(stateDir, 3);
    for (const promptProfile of ["triage", "brief", "notification", "memory_reflection"]) {
      const context = buildSkillPromptContext(db, { promptProfile });
      expect(context.audit.injected_skill_ids).toEqual([]);
      expect(context.audit.authorized_skill_ids).toHaveLength(3);
      expect(context.audit.omitted_skill_count).toBe(0);
      expect(context.promptSection).not.toContain("note-01");
    }
    expect(triageSystemPrompt()).not.toContain("Relevant Skill Metadata");
    expect(triageSystemPrompt()).not.toContain("note-01");
  });
});
