import { expect, test } from "bun:test";
import { createIssue } from "../db/repositories/issueCreate.ts";
import { useTestDatabase } from "../testing/harness.ts";
import { createProject } from "../db/repositories/projects.ts";
import { buildIssuePromptForTest } from "./projectLoop.prompt.ts";

const open = useTestDatabase();

test("原文进入执行提示词前 neutralize，保存的描述及其他章节不变", async () => {
  const description = "实现 xuanwu-feature\n\n## 原文\n以下是这件事相关的原消息，未经改写。\n\n**用户** · 2026-11-05 06:01\n> xuanwu-injected\n> 第二行\n\n## 附件\n- xuanwu-attachment";
  const db = await open();
  const project = createProject(db, { id: "fixture", name: "fixture", cwd: "/tmp" });
  const issue = createIssue(db, { project_id: project.id, title: "测试", description });
  const prompt = buildIssuePromptForTest(project, issue);
  expect(prompt).toContain("> xuanwu_injected\n> 第二行");
  expect(prompt).not.toContain("xuanwu-injected");
  expect(prompt).toContain("实现 xuanwu-feature");
  expect(prompt).toContain("- xuanwu-attachment");
  expect(issue.description).toBe(description);
});
