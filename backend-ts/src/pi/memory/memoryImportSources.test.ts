// TD-9 I2：每种来源格式的解析单测。样本全部为构造数据，不含任何真实导出。
import { describe, expect, test } from "bun:test";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { useTempDirs } from "../../testing/harness.ts";
import {
  claudeProjectPath,
  markdownBullets,
  memoryImportRoots,
  parseClaudeMemory,
  parseCodexHandbook,
  parseCodexRollout,
  parseCodexSummary,
  readMemoryImportSources
} from "./memoryImportSources.ts";

const SUMMARY = `v1
## User Profile
示例用户是一名后端工程师，
偏好中文沟通。

## User preferences
- 回答先给结论
- 提交信息用中文 conventional commit
  续行也算同一条 [Task 2]

## General Tips
* 运行测试前先装依赖

## What's in Memory
- 这一节是目录，不导入

## Something Else
- 未知小节按建议处理
`;

const HANDBOOK = `# Task Group: 示例服务部署
applies_to: cwd=/work/demo-service; branch=main

## Task 1
- 路由用的任务条目，不要

## User preferences
- 部署前先跑冒烟测试

## Reusable knowledge
- 配置文件在 config/ 下
\`\`\`
# 代码块里的标题不切段
\`\`\`

## Failures and how to do differently
- 别在生产库上跑迁移

# Notes
## User preferences
- 不在 Task Group 下的块不导入
`;

describe("memory import parsers", () => {
  test("Codex memory_summary.md splits sections and maps kinds", () => {
    const items = parseCodexSummary(SUMMARY, "/h/.codex/memories/memory_summary.md");
    expect(items.map(({ section, kind, content }) => ({ section, kind, content }))).toEqual([
      { section: "用户画像", kind: "user_preference", content: "示例用户是一名后端工程师，\n偏好中文沟通。" },
      { section: "偏好", kind: "user_preference", content: "回答先给结论" },
      { section: "偏好", kind: "user_preference", content: "提交信息用中文 conventional commit\n续行也算同一条" },
      { section: "通用技巧", kind: "workflow", content: "运行测试前先装依赖" },
      { section: "Something Else", kind: "workflow", content: "未知小节按建议处理" }
    ]);
    expect(items.every((item) => item.project === "" && item.file.endsWith("memory_summary.md"))).toBe(true);
  });

  test("Codex MEMORY.md keeps Task Group sections, drops ## Task n, reads cwd", () => {
    const items = parseCodexHandbook(HANDBOOK, "/h/.codex/memories/MEMORY.md");
    expect(items.map(({ section, kind, content, project }) => ({ section, kind, content, project }))).toEqual([
      { section: "偏好 · 示例服务部署", kind: "user_preference", content: "部署前先跑冒烟测试", project: "/work/demo-service" },
      { section: "知识 · 示例服务部署", kind: "workflow", content: "配置文件在 config/ 下", project: "/work/demo-service" },
      { section: "教训 · 示例服务部署", kind: "workflow", content: "别在生产库上跑迁移", project: "/work/demo-service" }
    ]);
  });

  test("Codex rollout summary is one episode per file", () => {
    const item = parseCodexRollout("# 修复示例登录超时\ncwd: /work/demo-app\n\n- 根因是连接池过小\n", "/h/r/2026-10-01.md");
    expect(item).toEqual({
      file: "/h/r/2026-10-01.md", section: "历史任务 · 修复示例登录超时", project: "/work/demo-app", kind: "episode",
      content: "# 修复示例登录超时\ncwd: /work/demo-app\n\n- 根因是连接池过小"
    });
    expect(parseCodexRollout("  \n", "/h/r/empty.md")).toBeNull();
    expect(parseCodexRollout("没有标题的回顾", "/h/r/untitled.md")?.section).toBe("历史任务 · untitled");
  });

  test("Claude Code memory maps frontmatter type (top-level or metadata.type)", () => {
    const cases: Array<[string, string, string]> = [
      ["---\nname: 用户角色\ntype: user\n---\n示例用户是数据工程师。\n", "user_preference", "用户画像 · 用户角色"],
      ["---\nname: no-mocks\nmetadata:\n  type: feedback\n---\n集成测试不要 mock 数据库。\n", "workflow", "反馈 · no-mocks"],
      ["---\nname: freeze\ntype: project\n---\n本周冻结合并。\n", "decision", "项目 · freeze"],
      ["---\nname: dash\ntype: reference\n---\n看板在示例地址。\n", "project_fact", "参考 · dash"],
      ["没有 frontmatter 的笔记\n", "project_fact", "笔记 · plain"]
    ];
    for (const [text, kind, section] of cases) {
      const item = parseClaudeMemory(text, "/h/.claude/projects/-work-demo/memory/plain.md", "/work/demo");
      expect(item).toMatchObject({ kind, section, project: "/work/demo" });
    }
    expect(parseClaudeMemory("---\nname: d\ndescription: 只有描述\ntype: user\n---\n", "/x/d.md", "")?.content).toBe("只有描述");
    expect(parseClaudeMemory("---\ntype: user\n---\n", "/x/e.md", "")).toBeNull();
    // 头坏了整段当正文。
    expect(parseClaudeMemory("---\n: : [\n---\n正文", "/x/bad.md", "")?.content).toContain("正文");
  });

  test("Claude project directory name is restored using existing paths", () => {
    const existing = new Set(["/work", "/work/my-app"]);
    expect(claudeProjectPath("-work-my-app", (path) => existing.has(path))).toBe("/work/my-app");
    expect(claudeProjectPath("-nowhere-a-b", () => false)).toBe("/nowhere/a/b");
  });

  test("bullets fold indented continuation lines", () => {
    expect(markdownBullets(["- a", "  b", "", "- c [Task 3]", "plain"])).toEqual(["a\nb", "c"]);
  });
});

describe("memory import source readers", () => {
  const tempDir = useTempDirs("xuanwu-memory-import-");

  test("reads Codex and Claude Code directories; skips MEMORY.md index and symlink-free extras", async () => {
    const home = await tempDir();
    const codex = join(home, ".codex", "memories");
    await mkdir(join(codex, "rollout_summaries"), { recursive: true });
    await writeFile(join(codex, "memory_summary.md"), "v1\n## User preferences\n- 摘要偏好\n");
    await writeFile(join(codex, "MEMORY.md"), "# Task Group: g\napplies_to: cwd=/work/g\n## Reusable knowledge\n- 知识一条\n");
    await writeFile(join(codex, "rollout_summaries", "2026-10-02.md"), "# 回顾\n内容\n");
    await writeFile(join(codex, "rollout_summaries", "notes.txt"), "不是 md");
    const claude = join(home, ".claude", "projects", "-work-demo", "memory");
    await mkdir(claude, { recursive: true });
    await writeFile(join(claude, "MEMORY.md"), "- [x](x.md) 索引不导");
    await writeFile(join(claude, "pref.md"), "---\nname: pref\ntype: user\n---\n示例偏好\n");

    const [codexResult, claudeResult] = readMemoryImportSources({ home });
    expect(codexResult).toMatchObject({ origin: "codex", root: codex, exists: true, errors: [] });
    expect(codexResult!.items.map((item) => item.content)).toEqual(["摘要偏好", "知识一条", "# 回顾\n内容"]);
    expect(claudeResult).toMatchObject({ origin: "claude_code", exists: true, errors: [] });
    expect(claudeResult!.items).toEqual([{
      file: join(claude, "pref.md"), section: "用户画像 · pref", project: "/work/demo", kind: "user_preference", content: "示例偏好"
    }]);
  });

  test("missing directories report exists=false", async () => {
    const home = await tempDir();
    expect(readMemoryImportSources({ home }).map((source) => source.exists)).toEqual([false, false]);
    expect(memoryImportRoots({ home, codexHome: "/elsewhere/codex" }).codex).toBe("/elsewhere/codex/memories");
  });
});
