// TD-8 B：从本机 claude / codex / pi 与项目目录导入技能。
// 所有数据都是构造的；"本机 agent 目录"是临时目录里的假 home，不读真实 ~/.claude、~/.codex、~/.pi。
import { describe, expect, test } from "bun:test";
import { mkdir, readdir, rm, stat, symlink, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { PEER_ADDRESS_HEADER, recordRequestPeerAddress } from "../http/peerAddress.ts";
import { createDefaultRouter } from "../http/server.ts";
import { listSkillLibrary, readLibrarySkillResource } from "./libraryService.ts";
import { importLocalSkill, listLocalSkillImportCandidates } from "./localImport.ts";
import { normalizeSkillSource } from "./managedSource.ts";
import { currentSkillRevision, readSkillCatalog, revisionPath } from "./managedStore.ts";
import { skillMarkdown, useKnowledgeSkillFixture, writeTree } from "./knowledgeSkillsTestFixtures.ts";

const fixture = useKnowledgeSkillFixture();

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
    expect((await router.handle(request("POST", "127.0.0.1", { agent: "claude", name: "../b" }))).status).toBe(400);
    expect((await router.handle(request("POST", "127.0.0.1", { agent: "claude", name: "/abs" }))).status).toBe(400);
    expect((await router.handle(request("POST", "127.0.0.1", { agent: "claude", name: "a/b" }))).status).toBe(404);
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

  test("文档中的鉴权说明、占位符、credentials.md 与设计令牌不会被误判为秘密", async () => {
    const { db, home } = await fixture();
    await writeTree(join(home, ".claude", "skills", "auth-guide"), {
      "SKILL.md": `${skillMarkdown("auth-guide", "Auth guidance.")}\nSet the bearer token via env before running.\n`,
      "references/credentials.md": "Authorization: Bearer <TOKEN>\nAPI_KEY=<your-api-key>\n",
      "references/theme.json": JSON.stringify({ colorToken: "common_level2_base_color", sizeToken: "common_h4_text_style__font_size" })
    });
    const [candidate] = (await listLocalSkillImportCandidates(db, {}, { home })).candidates;
    expect(candidate).toMatchObject({ id: "auth-guide", importable: true, blocked: [], problems: [] });
    const imported = await importLocalSkill(db, { agent: "claude", name: "auth-guide" }, { home });
    expect(imported.copied_files.sort()).toEqual(["SKILL.md", "references/credentials.md", "references/theme.json"]);
  });

  test("支持 agents、codex .system / superpowers / plugins 嵌套目录、项目 .pi/skills、大小写名称与符号链接去重", async () => {
    const { db, cwd, home, project } = await fixture();
    await writeTree(join(home, ".agents", "skills", "shared-skill"), { "SKILL.md": skillMarkdown("shared-skill") });
    await mkdir(join(home, ".claude", "skills"), { recursive: true });
    await symlink(join(home, ".agents", "skills", "shared-skill"), join(home, ".claude", "skills", "shared-skill"));
    await writeTree(join(home, ".codex", "skills", ".system", "sys-tool"), { "SKILL.md": skillMarkdown("sys-tool") });
    await writeTree(join(home, ".codex", "superpowers", "skills", "brainstorming"), { "SKILL.md": skillMarkdown("brainstorming") });
    await writeTree(join(home, ".codex", "plugins", "cache", "org", "deck", "1.0.0", "skills", "presentations"), { "SKILL.md": skillMarkdown("Presentations") });
    await writeTree(join(cwd, ".pi", "skills", "proj-pi"), { "SKILL.md": skillMarkdown("proj-pi") });

    const { candidates } = await listLocalSkillImportCandidates(db, { project_id: project.id }, { home });
    expect(candidates.map(item => [item.agent, item.name, item.id, item.importable])).toEqual([
      ["claude", "shared-skill", "shared-skill", true],
      ["codex", ".system/sys-tool", "sys-tool", true],
      ["codex-superpowers", "brainstorming", "brainstorming", true],
      ["codex-plugins", "org/deck/1.0.0/skills/presentations", "presentations", true],
      ["project-pi", "proj-pi", "proj-pi", true]
    ]);
    expect((await importLocalSkill(db, { agent: "codex", name: ".system/sys-tool" }, { home })).operation).toBe("installed");
    expect((await importLocalSkill(db, { agent: "codex-plugins", name: "org/deck/1.0.0/skills/presentations" }, { home })).skill.id).toBe("presentations");
    expect((await importLocalSkill(db, { agent: "project-pi", name: "proj-pi", project_id: project.id }, { home })).skill).toMatchObject({ scope: "project", project_id: project.id });
  });

  test("不同目录的同名技能真实副本自动按 ID 去重并提炼用途摘要与分类；已安装同名技能不再报红字冲突", async () => {
    const { db, home } = await fixture();
    await writeTree(join(home, ".claude", "skills", "chrome-use"), {
      "SKILL.md": skillMarkdown("chrome-use", "Browser automation in real Chrome. Use when opening web pages. 中文触发：搜一下。")
    });
    await writeTree(join(home, ".agents", "skills", "chrome-use"), {
      "SKILL.md": skillMarkdown("chrome-use", "Browser automation in real Chrome. Use when opening web pages.")
    });
    const first = await listLocalSkillImportCandidates(db, {}, { home });
    expect(first.duplicate_count).toBe(1);
    expect(first.candidates).toHaveLength(1);
    expect(first.candidates[0]).toMatchObject({
      id: "chrome-use",
      category: "browser",
      summary: "Browser automation in real Chrome.",
      sources_found: ["~/.claude/skills/chrome-use", "~/.agents/skills/chrome-use"],
      importable: true
    });
    // 从 agents 导入后，再次扫描仍只保留一条并识别为已导入，不报“已有同名技能”冲突。
    await importLocalSkill(db, { agent: "agents", name: "chrome-use" }, { home });
    const after = await listLocalSkillImportCandidates(db, {}, { home });
    expect(after.candidates).toHaveLength(1);
    expect(after.candidates[0]).toMatchObject({ id: "chrome-use", agent: "agents", status: "imported", problems: [], importable: false });
  });
});
