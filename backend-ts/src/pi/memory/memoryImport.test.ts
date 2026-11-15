// TD-9 I3–I4：候选表、扫描、忽略、秘密拦截与"收进来"入库。全部为构造数据。
import { describe, expect, test } from "bun:test";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { createProject } from "../../db/repositories/projects.ts";
import { getPiMemoryItem } from "../../db/repositories/pi.ts";
import { useTempDirs, useTestDatabase } from "../../testing/harness.ts";
import {
  acceptMemoryImportCandidate,
  ignoreMemoryImportCandidate,
  listMemoryImportCandidates,
  memoryImportContentHash,
  scanMemoryImportCandidates
} from "./memoryImport.ts";

// 运行时拼出来的假密钥，仓库里不出现完整字面量。
const FAKE_KEY = ["sk", "proj", "Z".repeat(28)].join("-");

describe("memory import candidates", () => {
  const openDatabase = useTestDatabase("xuanwu-memory-import-db-");
  const tempDir = useTempDirs("xuanwu-memory-import-home-");

  async function setup() {
    const db = await openDatabase();
    const home = await tempDir();
    const codex = join(home, ".codex", "memories");
    const claude = join(home, ".claude", "projects", "-work-demo", "memory");
    await mkdir(codex, { recursive: true });
    await mkdir(claude, { recursive: true });
    const writeSummary = (bullets: string[]) =>
      writeFile(join(codex, "memory_summary.md"), `v1\n## User preferences\n${bullets.map((line) => `- ${line}`).join("\n")}\n`);
    return { db, home, codex, claude, writeSummary };
  }

  test("two scans in the same millisecond still drop the candidate that vanished from the source", async () => {
    const { db, home, writeSummary } = await setup();
    const now = new Date("2026-11-07T12:00:00.000Z");
    await writeSummary(["回答先给结论", "旧的一条"]);
    expect(scanMemoryImportCandidates(db, { home, now }).candidates.map((item) => item.content)).toEqual(["回答先给结论", "旧的一条"]);
    await writeSummary(["回答先给结论"]);
    expect(scanMemoryImportCandidates(db, { home, now }).candidates.map((item) => item.content)).toEqual(["回答先给结论"]);
  });

  test("scan lists new candidates; source update adds a new candidate and drops the vanished one", async () => {
    const { db, home, writeSummary } = await setup();
    await writeSummary(["回答先给结论", "旧的一条"]);
    const first = scanMemoryImportCandidates(db, { home });
    expect(first.candidates.map((item) => item.content)).toEqual(["回答先给结论", "旧的一条"]);
    expect(first.counts.new).toBe(2);
    expect(first.sources.map((source) => [source.origin, source.exists, source.items])).toEqual([["codex", true, 2], ["claude_code", true, 0]]);

    await writeSummary(["回答先给结论", "新冒出来的一条"]);
    const second = scanMemoryImportCandidates(db, { home });
    expect(second.candidates.map((item) => item.content)).toEqual(["回答先给结论", "新冒出来的一条"]);
    // 没变的那条还是同一行。
    expect(second.candidates[0]!.id).toBe(first.candidates[0]!.id);
    expect(second.candidates[0]!.content_hash).toBe(memoryImportContentHash("回答先给结论"));
  });

  test("same content twice in one source becomes one candidate", async () => {
    const { db, home, codex, writeSummary } = await setup();
    await writeSummary(["重复的一条"]);
    await writeFile(join(codex, "MEMORY.md"), "# Task Group: g\n## User preferences\n- 重复的一条\n");
    expect(scanMemoryImportCandidates(db, { home }).candidates).toHaveLength(1);
  });

  test("ignored content does not come back, even after moving to another file", async () => {
    const { db, home, codex, writeSummary } = await setup();
    await writeSummary(["不想要的一条", "留着的一条"]);
    const [unwanted] = scanMemoryImportCandidates(db, { home }).candidates;
    expect(ignoreMemoryImportCandidate(db, unwanted!.id).status).toBe("ignored");

    const again = scanMemoryImportCandidates(db, { home });
    expect(again.candidates.map((item) => item.content)).toEqual(["留着的一条"]);
    expect(again.counts.ignored).toBe(1);

    await writeSummary(["留着的一条"]);
    await writeFile(join(codex, "MEMORY.md"), "# Task Group: g\n## Reusable knowledge\n- 不想要的一条\n");
    const moved = scanMemoryImportCandidates(db, { home });
    expect(moved.candidates.map((item) => item.content)).toEqual(["留着的一条"]);
    expect(listMemoryImportCandidates(db, { status: "ignored" }).map((item) => item.content)).toEqual(["不想要的一条"]);
  });

  test("rescanning the same machine and source refreshes suggested metadata", async () => {
    const { db, home, claude } = await setup();
    const file = join(claude, "preference.md");
    await writeFile(file, "---\nname: preference\ntype: user\n---\n使用中文回复。\n");
    const first = scanMemoryImportCandidates(db, { home }).candidates[0]!;
    await writeFile(file, "---\nname: preference\ntype: feedback\n---\n使用中文回复。\n");
    const second = scanMemoryImportCandidates(db, { home }).candidates[0]!;
    expect(second.id).toBe(first.id);
    expect(second.suggested_kind).toBe("workflow");
  });

  test("secret-like content is blocked, cannot be imported, and becomes new only after the source is fixed", async () => {
    const { db, home, writeSummary } = await setup();
    await writeSummary([`示例服务的 key 是 ${FAKE_KEY}`, "password: hunter2hunter2"]);
    const scan = scanMemoryImportCandidates(db, { home });
    expect(scan.candidates).toEqual([]);
    const blocked = listMemoryImportCandidates(db, { status: "blocked" });
    expect(blocked).toHaveLength(2);
    expect(blocked.every((item) => item.block_reason !== "")).toBe(true);
    expect(() => acceptMemoryImportCandidate(db, blocked[0]!.id, { authorizedBy: "manual_settings" })).toThrow(/blocked/);
    // 改正文绕过也不行：被拦下的只能改源文件。
    expect(() => acceptMemoryImportCandidate(db, blocked[0]!.id, { content: "干净的", authorizedBy: "manual_settings" })).toThrow(/blocked/);

    await writeSummary(["示例服务的 key 放在密钥管理里"]);
    const fixed = scanMemoryImportCandidates(db, { home });
    expect(fixed.candidates.map((item) => item.content)).toEqual(["示例服务的 key 放在密钥管理里"]);
    expect(fixed.counts.blocked).toBe(0);
  });

  test("accept writes user_explicit memory with import source, citation, key and global scope", async () => {
    const { db, home, codex, writeSummary } = await setup();
    await writeSummary(["回答先给结论"]);
    const [candidate] = scanMemoryImportCandidates(db, { home }).candidates;
    const { candidate: done, memory } = acceptMemoryImportCandidate(db, candidate!.id, { authorizedBy: "manual_settings" });
    expect(done).toMatchObject({ status: "imported", memory_id: memory.id });
    const stored = getPiMemoryItem(db, memory.id)!;
    expect({
      authority: stored.authority, authorized_by: stored.authorized_by, source_type: stored.source_type,
      citation_type: stored.citation_type, citation_id: stored.citation_id, scope: stored.scope, scope_id: stored.scope_id,
      kind: stored.kind, content: stored.content, memory_key: stored.memory_key, disabled: stored.disabled
    }).toEqual({
      authority: "user_explicit", authorized_by: "manual_settings", source_type: "import:codex",
      citation_type: "file", citation_id: join(codex, "memory_summary.md"), scope: "global", scope_id: "",
      kind: "user_preference", content: "回答先给结论",
      memory_key: `import.codex.${memoryImportContentHash("回答先给结论").slice(0, 12)}`, disabled: 0
    });
    expect(stored.authorized_at).not.toBe("");
    expect(stored.citation_label).toBe("Codex · 偏好");
    // 收过的不再是待筛选，也不能重复收。
    expect(scanMemoryImportCandidates(db, { home }).candidates).toEqual([]);
    expect(() => acceptMemoryImportCandidate(db, candidate!.id, { authorizedBy: "manual_settings" })).toThrow(/already imported/);
    expect(() => ignoreMemoryImportCandidate(db, candidate!.id)).toThrow(/already imported/);
  });

  test("accept maps project_hint to a matching Xuanwu project and allows editing content and kind", async () => {
    const { db, home, claude } = await setup();
    const projectRoot = await tempDir();
    const project = createProject(db, { id: "demo", name: "Demo", cwd: projectRoot });
    const dirName = projectRoot.replaceAll("/", "-");
    const memoryDir = join(home, ".claude", "projects", dirName, "memory");
    await mkdir(memoryDir, { recursive: true });
    await writeFile(join(memoryDir, "state.md"), "---\nname: state\ntype: project\n---\n本周冻结合并\n");
    await writeFile(join(claude, "other.md"), "---\nname: other\ntype: reference\n---\n不在玄武项目里的参考\n");
    const candidates = scanMemoryImportCandidates(db, { home }).candidates;
    const inProject = candidates.find((item) => item.content === "本周冻结合并")!;
    expect(inProject).toMatchObject({ origin: "claude_code", suggested_kind: "decision", project_hint: projectRoot });

    const { memory } = acceptMemoryImportCandidate(db, inProject.id, {
      content: "本周冻结合并（截至月底）", kind: "project_fact", authorizedBy: "manual_settings"
    });
    expect(memory).toMatchObject({
      scope: "project", scope_id: project.id, memory_type: "project", kind: "project_fact",
      content: "本周冻结合并（截至月底）", source_type: "import:claude_code",
      memory_key: `import.claude_code.${inProject.content_hash.slice(0, 12)}`
    });

    const other = candidates.find((item) => item.content === "不在玄武项目里的参考")!;
    expect(acceptMemoryImportCandidate(db, other.id, { authorizedBy: "manual_settings" }).memory.scope).toBe("global");
  });

  test("accept rejects unknown kinds, secret edits and missing user", async () => {
    const { db, home, writeSummary } = await setup();
    await writeSummary(["一条普通偏好"]);
    const [candidate] = scanMemoryImportCandidates(db, { home }).candidates;
    expect(() => acceptMemoryImportCandidate(db, candidate!.id, { kind: "commitment", authorizedBy: "manual_settings" })).toThrow(/kind must be one of/);
    expect(() => acceptMemoryImportCandidate(db, candidate!.id, { content: `改成 ${FAKE_KEY}`, authorizedBy: "manual_settings" })).toThrow(/secret/);
    expect(() => acceptMemoryImportCandidate(db, candidate!.id, { authorizedBy: "" })).toThrow(/confirming user/);
    expect(listMemoryImportCandidates(db, { status: "new" })).toHaveLength(1);
  });
});
