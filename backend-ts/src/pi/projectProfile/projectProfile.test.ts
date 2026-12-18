import { describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { mkdir, mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openDatabase, type RunnerDatabase } from "../../db/database.ts";
import { createPiMemoryItem } from "../../db/repositories/pi/memoryItems.ts";
import { getProjectProfile, saveProjectProfile } from "../../db/repositories/projectProfiles.ts";
import { createProject } from "../../db/repositories/projects.ts";
import { createDefaultRouter } from "../../http/server.ts";
import { useDatabaseCleanup } from "../../testing/harness.ts";
import type { TriageModel } from "../inbox/triageRunner.ts";
import { listDiscoveredRepos } from "./discoveredRepos.ts";
import { collectProfileEvidence, extractDomains, redactUrl } from "./profileEvidence.ts";
import { draftProjectProfile } from "./profileDraft.ts";
import { confirmField, editField, emptyFields, mergeDraft, profileSummaryLine, resolveSuggestion } from "./profileFields.ts";

// TD-10：项目名片。全部为构造数据（临时 git 仓库、假模型），不含真实项目内容。
const trackDatabase = useDatabaseCleanup();
const AT = "2026-11-05T08:00:00.000Z";

async function fixture(): Promise<{ db: RunnerDatabase; repo: string }> {
  const root = await mkdtemp(join(tmpdir(), "xuanwu-profile-"));
  const repo = join(root, "acme-web");
  await mkdir(join(repo, ".github", "workflows"), { recursive: true });
  await writeFile(join(repo, "README.md"), "# Acme Web\n官网与落地页。预览：https://app-dev.acme.test/tools ，文档见 https://github.com/acme/acme-web\n");
  await writeFile(join(repo, "package.json"), JSON.stringify({ name: "acme-web", scripts: { dev: "vite", "deploy:dev": "./deploy.sh dev", lint: "eslint ." } }));
  await writeFile(join(repo, "deploy.sh"), "#!/bin/sh\nrsync dist/ deploy@https://app.acme.test/\n");
  await writeFile(join(repo, ".github", "workflows", "ci.yml"), "name: ci\n");
  spawnSync("git", ["init", "-q", repo]);
  spawnSync("git", ["-C", repo, "remote", "add", "origin", "https://bot:secret-token@github.com/acme/acme-web.git"]);
  const db = await openDatabase({ stateDir: join(root, "state") }).then(trackDatabase);
  createProject(db, { cwd: repo, id: "acme-web", name: "acme-web" });
  return { db, repo };
}

const fakeModel = (output: unknown): TriageModel => async () => ({ output, model: "fake/profile" });

describe("profile fields (TD-10 第 2 节)", () => {
  test("drafts replace unconfirmed fields; confirmed fields only get a suggestion", () => {
    let fields = mergeDraft(emptyFields(), { aliases: { value: ["官网"], confidence: "medium", evidence: [] } }, AT).fields;
    expect(fields.aliases).toMatchObject({ value: ["官网"], origin: "inferred", confirmed: false });
    fields = editField(fields, "aliases", "官网，落地页", AT);
    expect(fields.aliases).toMatchObject({ value: ["官网", "落地页"], origin: "user", confirmed: true });
    const merged = mergeDraft(fields, { aliases: { value: ["官网", "movo-website"], confidence: "high", evidence: [] } }, AT);
    expect(merged.changed).toEqual(["aliases"]);
    expect(merged.fields.aliases.value).toEqual(["官网", "落地页"]);
    expect(merged.fields.aliases.suggestion?.value).toEqual(["官网", "movo-website"]);
    expect(resolveSuggestion(merged.fields, "aliases", "accept", AT).aliases).toMatchObject({ value: ["官网", "movo-website"], confirmed: true, suggestion: null });
    expect(resolveSuggestion(merged.fields, "aliases", "dismiss", AT).aliases).toMatchObject({ value: ["官网", "落地页"], suggestion: null });
    // 起草没给的字段保持原样；原样确认不改值
    expect(mergeDraft(fields, {}, AT).changed).toEqual([]);
    const inferred = mergeDraft(emptyFields(), { summary: { value: "官网前端", confidence: "low", evidence: [] } }, AT).fields;
    expect(confirmField(inferred, "summary", AT).summary).toMatchObject({ value: "官网前端", origin: "inferred", confirmed: true });
  });

  test("summary line for triage marks inferred parts", () => {
    let fields = mergeDraft(emptyFields(), {
      aliases: { value: ["官网"], confidence: "medium", evidence: [] },
      people: { value: [{ name: "甲", role: "落地页开发" }], confidence: "medium", evidence: [] },
    }, AT).fields;
    fields = editField(fields, "domains", ["app-dev.acme.test"], AT);
    expect(profileSummaryLine(fields)).toBe("｜别名 官网（推断）｜域名 app-dev.acme.test｜相关的人 甲（落地页开发）（推断）");
    expect(profileSummaryLine(undefined)).toBe("");
  });

  test("summary line appends high-confidence alias and people suggestions without mutating confirmed values", () => {
    let fields = editField(emptyFields(), "aliases", ["movo-mobile"], AT);
    fields = editField(fields, "people", [{ name: "赵艺博", role: "后端" }], AT);
    const merged = mergeDraft(fields, {
      aliases: { value: ["movo-mobile", "MOVO Android"], confidence: "high", evidence: [] },
      people: { value: [{ name: "赵艺博", role: "后端" }, { name: "琳", role: "测试" }], confidence: "high", evidence: [] },
    }, AT).fields;
    expect(merged.aliases.value).toEqual(["movo-mobile"]);
    // 追加的建议单独标「（推断）」，确认值不带标记。
    expect(profileSummaryLine(merged)).toContain("别名 movo-mobile、MOVO Android（推断）");
    expect(profileSummaryLine(merged)).toContain("相关的人 赵艺博（后端）、琳（测试）（推断）");
  });
});

describe("evidence and drafting (TD-10 第 3 节)", () => {
  test("collects repo, memory and import evidence without leaking remote credentials", async () => {
    const { db } = await fixture();
    createPiMemoryItem(db, { id: "m1", scope: "project", scope_id: "acme-web", kind: "project_fact", content: "dev 环境部署后要通知测试" });
    db.sqlite.run(`insert into pi_memory_import_candidates (origin, file, section, content_hash, content, suggested_kind, project_hint, scanned_at)
      values ('codex','MEMORY.md','偏好','h1','落地页改动要同步 acme-mobile','user_preference','/Users/demo/acme-web',?),
             ('codex','r.md','历史任务 · 部署 AI 页面到 dev','h2','长回顾','episode','/Users/demo/acme-web/',?),
             ('codex','r.md','偏好','h3','别的仓库','user_preference','/Users/demo/other-repo',?)`, [AT, AT, AT]);
    const bundle = collectProfileEvidence(db, (await import("../../db/repositories/projects.ts")).getProject(db, "acme-web")!);
    expect(bundle.repo_url).toBe("https://github.com/acme/acme-web.git");
    expect(bundle.domains).toEqual(["app-dev.acme.test", "app.acme.test"]);
    const labels = bundle.evidence.map((item) => item.label);
    for (const label of ["git remote origin", "README.md", "package.json", "部署 / CI 文件", "仓库里出现的域名", "项目记忆", "codex · 偏好", "Codex 在这个仓库做过的事（标题）"]) {
      expect(labels).toContain(label);
    }
    expect(JSON.stringify(bundle)).not.toContain("secret-token");
    expect(bundle.evidence.find((item) => item.label === "package.json")?.text).toContain("deploy:dev: ./deploy.sh dev");
    expect(JSON.stringify(bundle)).not.toContain("别的仓库");
    expect(listDiscoveredRepos(db)).toEqual([{ name: "other-repo", path: "/Users/demo/other-repo", candidates: 1 }]);
  });

  test("model fills fields with cited evidence; repo_url stays from git; confirmed fields become suggestions", async () => {
    const { db } = await fixture();
    const output = "```json\n" + JSON.stringify({
      summary: { value: "Acme 官网与落地页前端", confidence: "high", evidence: ["E2"] },
      aliases: { value: ["官网", "落地页"], confidence: "medium", evidence: ["E2", "E99"] },
      domains: { value: ["app-dev.acme.test"], confidence: "high", evidence: ["E5"] },
      environments: { value: [{ name: "dev", url: "https://app-dev.acme.test", deploy: "./deploy.sh dev" }], confidence: "medium", evidence: ["E3"] },
      repo_url: { value: "https://evil.example/x.git", confidence: "high", evidence: [] },
    }) + "\n```";
    const project = (await import("../../db/repositories/projects.ts")).getProject(db, "acme-web")!;
    const first = await draftProjectProfile(db, project, { model: fakeModel(output), now: () => new Date(AT) });
    expect(first.model).toBe("fake/profile");
    expect(first.profile.fields.repo_url).toMatchObject({ value: "https://github.com/acme/acme-web.git", confidence: "high" });
    expect(first.profile.fields.aliases.evidence.map((item) => item.label)).toEqual(["README.md"]);
    expect(first.profile.fields.environments.value).toEqual([{ name: "dev", url: "https://app-dev.acme.test", deploy: "./deploy.sh dev" }]);

    saveProjectProfile(db, "acme-web", { fields: editField(first.profile.fields, "summary", "官网", AT) });
    const second = await draftProjectProfile(db, project, { model: fakeModel(output), now: () => new Date(AT) });
    expect(second.profile.fields.summary).toMatchObject({ value: "官网", confirmed: true, suggestion: { value: "Acme 官网与落地页前端" } });
    expect(second.profile.revision).toBe(3);
  });

  test("without a model only deterministic fields are saved, and the reason is recorded", async () => {
    const { db } = await fixture();
    const project = (await import("../../db/repositories/projects.ts")).getProject(db, "acme-web")!;
    const result = await draftProjectProfile(db, project, { now: () => new Date(AT) });
    expect(result.profile.fields.repo_url.value).toBe("https://github.com/acme/acme-web.git");
    expect(result.profile.fields.domains.value).toEqual(["app-dev.acme.test", "app.acme.test"]);
    expect(result.profile.fields.summary.value).toBe("");
    expect(result.notes).toContain("没有可用模型，只保存了能直接确定的字段");
    const failing: TriageModel = async () => { throw new Error("boom"); };
    expect((await draftProjectProfile(db, project, { model: failing })).notes).toContain("模型整理失败：boom");
  });

  test("helpers", () => {
    expect(redactUrl("https://u:p@github.com/a/b.git")).toBe("https://github.com/a/b.git");
    expect(extractDomains("see https://shields.io/x and http://localhost:3000 and https://api.acme.test:8443/v1")).toEqual(["api.acme.test"]);
  });
});

describe("HTTP (TD-10 第 4 节)", () => {
  test("read, draft, edit, confirm, suggestion; managed executors cannot write", async () => {
    const { db } = await fixture();
    const router = createDefaultRouter({ database: db });
    const call = async (path: string, init: RequestInit = {}) => {
      const response = await router.handle(new Request(`http://127.0.0.1:3008${path}`, { ...init, headers: { "content-type": "application/json", ...(init.headers ?? {}) } }));
      return { status: response.status, body: await response.json() as Record<string, any> };
    };
    expect((await call("/api/projects/acme-web/profile")).body.profile).toMatchObject({ revision: 0, fields: { summary: { value: "" } } });
    expect((await call("/api/projects/nope/profile")).status).toBe(404);
    expect((await call("/api/projects/acme-web/profile/draft", { method: "POST", body: "{}" })).body.profile.fields.repo_url.value).toContain("acme-web");
    const edited = await call("/api/projects/acme-web/profile/fields/people", { method: "PUT", body: JSON.stringify({ value: [{ name: "甲", role: "落地页" }] }) });
    expect(edited.body.profile.fields.people).toMatchObject({ origin: "user", confirmed: true, value: [{ name: "甲", role: "落地页" }] });
    expect((await call("/api/projects/acme-web/profile/fields/domains/confirm", { method: "POST", body: "{}" })).body.profile.fields.domains.confirmed).toBe(true);
    expect((await call("/api/projects/acme-web/profile/fields/bogus/confirm", { method: "POST", body: "{}" })).status).toBe(400);
    expect((await call("/api/projects/acme-web/profile/fields/summary/suggestion", { method: "POST", body: JSON.stringify({ action: "maybe" }) })).status).toBe(400);
    expect((await call("/api/projects/acme-web/profile/fields/summary", { method: "PUT", body: JSON.stringify({ value: "x" }), headers: { "x-xuanwu-managed-execution": "1" } })).status).toBe(403);
    expect((await call("/api/project-profiles/discovered-repos")).body).toEqual({ repos: [] });
    expect(getProjectProfile(db, "acme-web")?.revision).toBe(3);
    const audits = db.sqlite.query<{ event_type: string }, []>("select event_type from pi_action_events where event_type like 'project_profile.%' order by rowid").all();
    expect(audits.map((row) => row.event_type)).toEqual(["project_profile.drafted", "project_profile.field_edited", "project_profile.field_confirmed"]);
  });
});
