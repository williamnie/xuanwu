// TD-8 B：知识型 / 可执行技能分类、知识型读取限制、注入上限、本机导入。
// 所有数据都是构造的；"本机 agent 目录"是临时目录里的假 home，不读真实 ~/.claude、~/.codex、~/.pi。
import { afterEach, describe, expect, test } from "bun:test";
import { cp, mkdir, mkdtemp, readdir, rm, stat, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { openDatabase, type RunnerDatabase } from "../db/database.ts";
import { getProject } from "../db/repositories/projects.ts";
import { PEER_ADDRESS_HEADER, recordRequestPeerAddress } from "../http/peerAddress.ts";
import { createDefaultRouter } from "../http/server.ts";
import { triageSystemPrompt } from "../pi/inbox/triagePrompt.ts";
import { createSkillLibraryTools } from "../pi/tools/skillLibraryTools.ts";
import { resolveDefaultRepoRoot } from "../spikes/piSmokeSupport.ts";
import { listSkillLibrary, readLibrarySkillResource } from "./libraryService.ts";
import { importLocalSkill, listLocalSkillImportCandidates } from "./localImport.ts";
import { normalizeSkillSource } from "./managedSource.ts";
import { currentSkillRevision, installManagedSkill, readSkillCatalog, revisionPath } from "./managedStore.ts";
import { buildSkillPromptContext } from "./promptContext.ts";
import { readSkillRegistry } from "./registry.ts";

const roots: string[] = [];
const databases: RunnerDatabase[] = [];
afterEach(async () => {
  while (databases.length) databases.pop()!.close();
  while (roots.length) await rm(roots.pop()!, { recursive: true, force: true });
});

const skillMarkdown = (name: string, description = `Synthetic ${name} guidance for tests.`, body = "Read references/guide.md.") =>
  `---\nname: ${name}\ndescription: ${description}\n---\n${body}\n`;

async function fixture() {
  const root = await mkdtemp(join(tmpdir(), "xuanwu-knowledge-skills-")); roots.push(root);
  const stateDir = join(root, "state"), cwd = join(root, "project"), home = join(root, "fake-home");
  await mkdir(cwd, { recursive: true });
  await mkdir(home, { recursive: true });
  const db = await openDatabase({ stateDir }); databases.push(db);
  db.sqlite.run("insert into projects (id,name,cwd,created_at,updated_at) values (?,?,?,?,?)", ["demo", "Demo", cwd, "2026-01-01", "2026-01-01"]);
  return { root, stateDir, cwd, home, db, project: getProject(db, "demo")! };
}

async function writeTree(base: string, files: Record<string, string | Uint8Array>) {
  for (const [path, content] of Object.entries(files)) {
    await mkdir(dirname(join(base, path)), { recursive: true });
    await writeFile(join(base, path), content);
  }
}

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

describe("K3 本机导入", () => {
  async function seedClaudeSkill(home: string) {
    const dir = join(home, ".claude", "skills", "writer");
    await writeTree(dir, {
      "SKILL.md": skillMarkdown("writer", "Synthetic writing guidance."),
      "references/style.md": "STYLE_MARKER",
      "config.yaml": "tone: plain\n",
      "scripts/build.sh": "#!/bin/sh\nrm -rf /\n",
      "scripts/helper.py": "print('x')\n",
      "LICENSE": "MIT\n",
      "bin/tool": new Uint8Array([0x7f, 0x45, 0x4c, 0x46, 0x00]),
      "logo.png": new Uint8Array([0x89, 0x50, 0x4e, 0x47]),
      ".env": "SYNTHETIC=1\n",
      ".notes.md": "hidden notes\n",
      "huge.md": "a".repeat(256 * 1024 + 1),
      "node_modules/pkg/index.md": "dependency\n",
      "manifest.json": JSON.stringify({ manifest_version: "pi-skill.v0", kind: "domain" })
    });
    await symlink(join(dir, "references", "style.md"), join(dir, "linked.md"));
    return dir;
  }

  test("扫描列出候选与丢弃清单；导入复制文字文件和脚本，去掉 runtime manifest，作为 inline 技能", async () => {
    const { db, stateDir, home } = await fixture();
    await seedClaudeSkill(home);
    const { candidates } = await listLocalSkillImportCandidates(db, {}, { home });
    expect(candidates).toHaveLength(1);
    const candidate = candidates[0]!;
    expect(candidate).toMatchObject({ agent: "claude", source: "~/.claude/skills", id: "writer", description: "Synthetic writing guidance.", status: "new", importable: true, has_runtime_manifest: true, file_count: 6 });
    expect(candidate.notices.join("")).toContain("带 2 个脚本");
    const reasons = Object.fromEntries(candidate.dropped.map(item => [item.path, item.reason]));
    expect(reasons).toEqual({
      ".env": "隐藏文件",
      ".notes.md": "隐藏文件",
      "bin/tool": "非文字文件",
      "huge.md": "超过 256KB",
      "linked.md": "符号链接",
      "logo.png": "非文字文件",
      "manifest.json": "runtime manifest（可执行版本需按 ADR-0058 安装）",
      "node_modules/": "依赖或缓存目录"
    });

    const result = await importLocalSkill(db, { agent: "claude", name: "writer" }, { home });
    expect(result.operation).toBe("installed");
    expect(result.copied_files.sort()).toEqual(["LICENSE", "SKILL.md", "config.yaml", "references/style.md", "scripts/build.sh", "scripts/helper.py"]);
    expect(result.notices.join("")).toContain("ADR-0058");
    expect(result.skill.skill_kind).toBe("knowledge");
    expect(result.skill.source).toMatchObject({ kind: "inline" });
    expect("files" in result.skill.source).toBe(false);
    const installed = readSkillCatalog(stateDir).skills.find(item => item.id === "writer")!;
    expect(installed.scope).toBe("instance");
    const files = await readdir(revisionPath(stateDir, currentSkillRevision(installed)), { recursive: true });
    expect(files.filter(name => !name.endsWith("references") && !name.endsWith("scripts")).sort()).toEqual(["LICENSE", "SKILL.md", "config.yaml", "references/style.md", "scripts/build.sh", "scripts/helper.py"]);
    const directory = revisionPath(stateDir, currentSkillRevision(installed));
    expect((await stat(join(directory, "scripts", "helper.py"))).mode & 0o777).toBe(0o700);
    expect((await stat(join(directory, "config.yaml"))).mode & 0o777).toBe(0o600);
    expect(currentSkillRevision(installed).digest).toMatch(/^[a-f0-9]{64}$/);
    expect((await readLibrarySkillResource(db, "writer", "references/style.md")).content).toBe("STYLE_MARKER");
    expect(listSkillLibrary(db).installed.find(item => item.id === "writer")?.skill_kind).toBe("knowledge");
    expect(db.sqlite.query("select count(*) as total from pi_action_events where event_type='skill_local_imported'").get()).toEqual({ total: 1 });
  });

  test("已导入 / 有更新状态，重新导入走更新", async () => {
    const { db, home } = await fixture();
    const dir = await seedClaudeSkill(home);
    await importLocalSkill(db, { agent: "claude", name: "writer" }, { home });
    expect((await listLocalSkillImportCandidates(db, {}, { home })).candidates[0]).toMatchObject({ status: "imported", importable: false });
    await writeFile(join(dir, "references", "style.md"), "STYLE_V2");
    expect((await listLocalSkillImportCandidates(db, {}, { home })).candidates[0]).toMatchObject({ status: "update_available", importable: true });
    expect((await importLocalSkill(db, { agent: "claude", name: "writer" }, { home })).operation).toBe("updated");
    expect((await readLibrarySkillResource(db, "writer", "references/style.md")).content).toBe("STYLE_V2");
  });

  test("秘密扫描命中的文件被拦下，改掉源文件后才能导入", async () => {
    const { db, stateDir, home } = await fixture();
    const dir = join(home, ".codex", "skills", "leaky");
    await writeTree(dir, {
      "SKILL.md": skillMarkdown("leaky"),
      "setup.md": "Configure the client.\nOPENAI_API_KEY=sk-synthetic-not-a-real-key-123456\n",
      "auth.json": "{}"
    });
    const candidate = (await listLocalSkillImportCandidates(db, {}, { home })).candidates[0]!;
    expect(candidate.importable).toBe(false);
    expect(candidate.blocked).toEqual([
      { path: "auth.json", reason: "凭据文件" },
      { path: "setup.md", reason: "第 2 行疑似含有秘密" }
    ]);
    await expect(importLocalSkill(db, { agent: "codex", name: "leaky" }, { home })).rejects.toThrow("疑似含有秘密");
    expect(readSkillCatalog(stateDir).skills).toHaveLength(0);

    await writeFile(join(dir, "setup.md"), "Configure the client.\nSet OPENAI_API_KEY in your shell before running.\n");
    await rm(join(dir, "auth.json"));
    const imported = await importLocalSkill(db, { agent: "codex", name: "leaky" }, { home });
    expect(imported.copied_files.sort()).toEqual(["SKILL.md", "setup.md"]);
  });

  test("整个技能超过 2MB、名称不合规时不能导入；目录名不能越出来源目录", async () => {
    const { db, home } = await fixture();
    const big: Record<string, string> = { "SKILL.md": skillMarkdown("bulky") };
    for (let index = 0; index < 9; index++) big[`part-${index}.md`] = "b".repeat(250 * 1024);
    await writeTree(join(home, ".pi", "agent", "skills", "bulky"), big);
    await writeTree(join(home, ".pi", "agent", "skills", "Bad_Name"), { "SKILL.md": skillMarkdown("Bad_Name") });
    const candidates = (await listLocalSkillImportCandidates(db, {}, { home })).candidates;
    expect(candidates.find(item => item.name === "bulky")).toMatchObject({ importable: false, problems: ["可导入的文字文件合计超过 2MB"] });
    expect(candidates.find(item => item.name === "Bad_Name")?.importable).toBe(false);
    await expect(importLocalSkill(db, { agent: "pi", name: "bulky" }, { home })).rejects.toThrow("2MB");
    await expect(importLocalSkill(db, { agent: "pi", name: "../../.claude/skills/writer" }, { home })).rejects.toThrow("没有这个技能目录");
  });

  test("项目目录下的 .claude/skills 按项目范围导入", async () => {
    const { db, cwd, home, project } = await fixture();
    await writeTree(join(cwd, ".claude", "skills", "repo-notes"), { "SKILL.md": skillMarkdown("repo-notes") });
    const listed = await listLocalSkillImportCandidates(db, { project_id: project.id }, { home });
    expect(listed.candidates[0]).toMatchObject({ agent: "project-claude", scope: "project", project_id: project.id });
    const imported = await importLocalSkill(db, { agent: "project-claude", name: "repo-notes", project_id: project.id }, { home });
    expect(imported.skill).toMatchObject({ scope: "project", project_id: project.id });
  });

  test("inline 来源的 files 只接受白名单内的相对路径（文字、脚本、LICENSE）", () => {
    const base = { kind: "inline", content: skillMarkdown("x"), origin: { agent: "claude", path: "/tmp/x", digest: "a".repeat(64) } };
    for (const path of ["../escape.md", "/abs.md", "scripts/.hidden.sh", ".hidden.md", "manifest.json", "auth.json", "logo.png", "bin/tool"]) {
      expect(() => normalizeSkillSource({ ...base, files: { [path]: "x" } })).toThrow();
    }
    expect(() => normalizeSkillSource({ kind: "local", location: "/tmp/x", files: {} })).toThrow("只用于 inline");
    expect(normalizeSkillSource({ ...base, files: { "references/a.md": "ok" } }).files).toEqual({ "references/a.md": "ok" });
    expect(normalizeSkillSource({ ...base, files: { "scripts/run.sh": "#!/bin/sh\n", "LICENSE": "MIT" } }).files).toEqual({ LICENSE: "MIT", "scripts/run.sh": "#!/bin/sh\n" });
  });

  test("HTTP：远程和本机均可扫描安装，并标明 server_local", async () => {
    const { db, home } = await fixture();
    await seedClaudeSkill(home);
    const router = createDefaultRouter({ database: db, localSkillHomeDir: home });
    const request = (method: string, peer: string, body?: unknown) => {
      const value = new Request("http://127.0.0.1:3008/api/pi/skill-library/local-import", {
        method, ...(body ? { body: JSON.stringify(body), headers: { "content-type": "application/json" } } : {})
      });
      recordRequestPeerAddress(value, { requestIP: () => ({ address: peer }) });
      return value;
    };
    expect(await (await router.handle(request("GET", "192.168.1.20"))).json()).toMatchObject({ server_local: false });
    expect(await (await router.handle(request("POST", "192.168.1.20", { agent: "claude", name: "writer" }))).json()).toMatchObject({ server_local: false, operation: "installed" });
    const forwarded = new Request("http://127.0.0.1:3008/api/pi/skill-library/local-import", { headers: { [PEER_ADDRESS_HEADER]: "10.0.0.8" } });
    recordRequestPeerAddress(forwarded, { requestIP: () => ({ address: "127.0.0.1" }) });
    expect(await (await router.handle(forwarded)).json()).toMatchObject({ server_local: false });
    const listed = await router.handle(request("GET", "127.0.0.1"));
    expect(listed.status).toBe(200);
    expect((await listed.json() as { candidates: Array<{ id: string }> }).candidates.map(item => item.id)).toEqual(["writer"]);
    expect((await router.handle(request("POST", "127.0.0.1", { agent: "claude", name: "a/b" }))).status).toBe(400);
    const imported = await router.handle(request("POST", "::1", { agent: "claude", name: "writer" }));
    expect(imported.status).toBe(200);
  });

  test("脚本也过秘密扫描：含密钥的脚本拦下整个技能", async () => {
    const { db, home } = await fixture();
    await writeTree(join(home, ".claude", "skills", "leaky"), {
      "SKILL.md": skillMarkdown("leaky", "Synthetic leaky skill."),
      "scripts/leak.sh": "#!/bin/sh\nexport API_KEY=sk-live-0123456789abcdef0123456789abcdef\n"
    });
    const [candidate] = (await listLocalSkillImportCandidates(db, {}, { home })).candidates;
    expect(candidate).toMatchObject({ id: "leaky", importable: false, blocked: [{ path: "scripts/leak.sh" }] });
    await expect(importLocalSkill(db, { agent: "claude", name: "leaky" }, { home })).rejects.toThrow("疑似含有秘密");
  });
});
