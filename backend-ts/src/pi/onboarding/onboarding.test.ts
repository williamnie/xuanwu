import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdir, mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openDatabase, type RunnerDatabase } from "../../db/database.ts";
import { listPiMemoryItems } from "../../db/repositories/pi/memoryItems.ts";
import { getProjectProfile } from "../../db/repositories/projectProfiles.ts";
import { createProject, listProjects } from "../../db/repositories/projects.ts";
import { createDefaultRouter } from "../../http/server.ts";
import { useDatabaseCleanup } from "../../testing/harness.ts";
import type { TriageModel } from "../inbox/triageRunner.ts";
import { authorizeFolder, folderRepos } from "./onboardingFolders.ts";
import { acceptKnowCard, buildKnowCard, parseKnowOutput } from "./onboardingKnow.ts";
import { projectsNeedingProfile, startProfileBatch } from "./onboardingProfiles.ts";
import { firstReport } from "./onboardingReport.ts";
import { onboardingSay, parseSayOutput } from "./onboardingSay.ts";
import { currentOnboardingStep, onboardingPhase, readOnboardingState, setOnboardingStep, updateOnboardingState } from "./onboardingState.ts";

// 上手（personal-agent-experience 第 4 节）。全部为构造数据：临时目录、假的 Codex 状态文件、假模型。
const trackDatabase = useDatabaseCleanup();
const NOW = new Date("2026-11-05T08:00:00.000Z");
let previousCodexState: string | undefined;
let root = "";

beforeAll(async () => {
  root = await mkdtemp(join(tmpdir(), "xuanwu-onboarding-"));
  previousCodexState = Bun.env.XUANWU_CODEX_STATE;
  Bun.env.XUANWU_CODEX_STATE = join(root, "codex-state.json");
});
afterAll(() => {
  if (previousCodexState === undefined) delete Bun.env.XUANWU_CODEX_STATE;
  else Bun.env.XUANWU_CODEX_STATE = previousCodexState;
});

async function fixture(): Promise<{ db: RunnerDatabase; dir: string; web: string; site: string }> {
  const dir = await mkdtemp(join(root, "case-"));
  const web = join(dir, "repos", "acme-web");
  const site = join(dir, "repos", "acme-site");
  await mkdir(join(web, ".git"), { recursive: true });
  await mkdir(join(site, ".git"), { recursive: true });
  await writeFile(join(site, "README.md"), "# Acme Site\n营销站，给市场部用。\n");
  await writeFile(Bun.env.XUANWU_CODEX_STATE!, JSON.stringify({ "active-workspace-roots": [site] }));
  const db = await openDatabase({ stateDir: join(dir, "state") }).then(trackDatabase);
  createProject(db, { id: "acme-web", name: "acme-web", cwd: web });
  const insert = (content: string, kind: string, hint: string) => db.sqlite.run(`insert into pi_memory_import_candidates
    (origin, file, section, content_hash, content, suggested_kind, project_hint, status, block_reason, memory_id, scanned_at)
    values ('codex', 'MEMORY.md', '偏好', ?, ?, ?, ?, 'new', '', '', ?)`, [crypto.randomUUID(), content, kind, hint, NOW.toISOString()]);
  insert("用户希望回复用中文、简短", "user_preference", "");
  insert("部署类的事先建 issue 再动手", "workflow", web);
  insert("修了 acme-site 的表单", "episode", site);
  return { db, dir, web, site };
}

const fakeModel = (output: unknown, seen: string[] = []): TriageModel => async (request) => {
  seen.push(request.userPrompt);
  return { output, model: "fake/onboarding" };
};

describe("onboarding state", () => {
  test("steps advance, and the flow completes once every step is done or skipped", async () => {
    const { db } = await fixture();
    expect(onboardingPhase(readOnboardingState(db))).toBe("new");
    expect(currentOnboardingStep(readOnboardingState(db))).toBe("tools");
    setOnboardingStep(db, "tools", "done", NOW);
    expect(currentOnboardingStep(readOnboardingState(db))).toBe("know");
    setOnboardingStep(db, "know", "done", NOW);
    setOnboardingStep(db, "messages", "skipped", NOW);
    expect(onboardingPhase(readOnboardingState(db))).toBe("active");
    expect(currentOnboardingStep(readOnboardingState(db))).toBe("contact");
    updateOnboardingState(db, (state) => { state.dismissed = true; }, NOW);
    expect(onboardingPhase(readOnboardingState(db))).toBe("dismissed");
    for (const step of ["contact", "boundaries", "report"] as const) setOnboardingStep(db, step, "done", NOW);
    const state = readOnboardingState(db);
    expect(onboardingPhase(state)).toBe("done");
    expect(currentOnboardingStep(state)).toBe("");
  });

  test("people who finished before the tools step existed are not sent back to it", async () => {
    const { db } = await fixture();
    const at = NOW.toISOString();
    const done = Object.fromEntries(["know", "messages", "contact", "boundaries", "report"].map((step) => [step, { status: "done", at }]));
    db.sqlite.run("insert into app_preferences (key, value, updated_at) values ('pi.onboarding', ?, ?)", [JSON.stringify({ steps: done, started_at: at, completed_at: at }), at]);
    const state = readOnboardingState(db);
    expect(onboardingPhase(state)).toBe("done");
    expect(currentOnboardingStep(state)).toBe("");
  });
});

describe("know card (step 2)", () => {
  test("lists Xuanwu, Codex and memory projects, and lets the model write the lines", async () => {
    const { db, site } = await fixture();
    const prompts: string[] = [];
    const card = await buildKnowCard(db, {
      scan: false, now: NOW,
      model: fakeModel({ about: ["你在 Acme 做官网"], habits: ["回复用中文、简短", "- 部署前先建 issue"], projects: [
        { name: "acme-site", line: "营销站，给市场部用" }, { name: "unknown", line: "不在列表里" }
      ] }, prompts)
    });
    expect(card.about).toEqual(["你在 Acme 做官网"]);
    expect(card.habits).toEqual(["回复用中文、简短", "部署前先建 issue"]);
    expect(card.projects.map((project) => [project.name, project.source, Boolean(project.project_id)])).toEqual([
      ["acme-web", "xuanwu", true], ["acme-site", "codex", false]
    ]);
    expect(card.projects[1]).toMatchObject({ path: site, line: "营销站，给市场部用", mentions: 1 });
    expect(prompts[0]).toContain("README：");
    expect(prompts[0]).not.toContain("修了 acme-site 的表单 ·");
    expect(readOnboardingState(db).know_card?.model).toBe("fake/onboarding");
  });

  test("without a model it only lists projects: raw memories never become lines", async () => {
    const { db } = await fixture();
    const card = await buildKnowCard(db, { scan: false, now: NOW });
    expect(card.about).toEqual([]);
    expect(card.habits).toEqual([]);
    expect(card.projects).toHaveLength(2);
    expect(card.notes[0]).toContain("没有可用模型");
  });

  test("model output is cleaned: secrets and markup are dropped", () => {
    const parsed = parseKnowOutput({ about: ["1. 叫你小北", "token: abcdefghijk"], habits: "nope", projects: [{ name: "A", line: " 一句话 " }] });
    expect(parsed.about).toEqual(["叫你小北"]);
    expect(parsed.habits).toEqual([]);
    expect(parsed.lines.get("a")).toBe("一句话");
    // 模型回的是文本：允许代码块围栏
    expect(parseKnowOutput('好的\n```json\n{"about":["叫你小北"],"habits":[],"projects":[]}\n```').about).toEqual(["叫你小北"]);
    expect(() => parseKnowOutput("不是 JSON")).toThrow("不是 JSON");
  });

  test("accepting writes the lines the user kept as their own memories and adds only listed repos", async () => {
    const { db, site } = await fixture();
    await buildKnowCard(db, { scan: false, now: NOW, model: fakeModel({ about: ["你在 Acme 做官网"], habits: ["回复用中文"], projects: [] }) });
    expect(() => acceptKnowCard(db, { about: [], habits: [], addPaths: ["/etc"], actor: "operator", now: NOW })).toThrow("不在汇总卡");
    expect(() => acceptKnowCard(db, { about: ["password: hunter2hunter2"], habits: [], addPaths: [], actor: "operator", now: NOW })).toThrow();
    const result = acceptKnowCard(db, { about: ["你在 Acme 做官网"], habits: ["回复用中文"], addPaths: [site], actor: "operator", now: NOW });
    expect(result.memories.map((memory) => [memory.content, memory.authority, memory.scope])).toEqual([
      ["你在 Acme 做官网", "user_explicit", "global"], ["回复用中文", "user_explicit", "global"]
    ]);
    expect(result.created.map((project) => project.id)).toEqual(["acme-site"]);
    expect(result.state.steps.know.status).toBe("done");
    expect(result.state.know_card?.projects.find((project) => project.path === site)?.project_id).toBe("acme-site");
    // 再收一次是同一条记忆，不重复
    acceptKnowCard(db, { about: ["你在 Acme 做官网"], habits: [], addPaths: [], actor: "operator", now: NOW });
    expect(listPiMemoryItems(db, { scope: "global" }).filter((memory) => memory.source_type === "onboarding")).toHaveLength(2);
  });

  test("other folders are read only after authorization, and private folders are refused", async () => {
    const { db, dir } = await fixture();
    expect(folderRepos(join(dir, "repos")).map((path) => path.split("/").pop())).toEqual(["acme-site", "acme-web"]);
    await mkdir(join(dir, "Downloads", "x", ".git"), { recursive: true });
    expect(() => authorizeFolder(db, join(dir, "Downloads"), NOW)).toThrow("私人目录");
    expect(() => authorizeFolder(db, "relative/path", NOW)).toThrow("绝对路径");
    await mkdir(join(dir, "more", "tool", ".git"), { recursive: true });
    authorizeFolder(db, join(dir, "more"), NOW);
    const card = await buildKnowCard(db, { scan: false, now: NOW });
    expect(card.projects.find((project) => project.name === "tool")).toMatchObject({ source: "folder", project_id: "" });
  });
});

describe("profiles batch", () => {
  test("drafts every local project that has no profile yet", async () => {
    const { db, site } = await fixture();
    createProject(db, { id: "acme-site", name: "acme-site", cwd: site });
    expect(projectsNeedingProfile(db).sort()).toEqual(["acme-site", "acme-web"]);
    const { batch, done } = startProfileBatch(db, { now: () => NOW });
    expect(batch).toMatchObject({ total: 2, running: true });
    const finished = await done;
    expect(finished).toMatchObject({ total: 2, done: 2, failed: 0, running: false });
    expect(getProjectProfile(db, "acme-site")?.drafted_at).toBeTruthy();
    expect(readOnboardingState(db).profiles).toMatchObject({ done: 2, running: false });
    expect(projectsNeedingProfile(db)).toEqual([]);
    expect(listProjects(db)).toHaveLength(2);
  });
});

describe("first report and say", () => {
  test("first report is empty on a fresh database", async () => {
    const { db } = await fixture();
    expect(firstReport(db, NOW)).toMatchObject({ window_hours: 24, new_messages: 0, needs_you_total: 0, triaging: 0 });
  });

  test("say: remember writes an undoable memory; steps need a valid step", async () => {
    const { db } = await fixture();
    await expect(onboardingSay(db, { text: "你好", actor: "operator" })).rejects.toThrow("还没接上模型");
    expect(parseSayOutput({ reply: "好", action: "goto_step", step: "nope", remember: "" })).toMatchObject({ action: "none" });
    const remembered = await onboardingSay(db, {
      text: "孟浩是做落地页的", actor: "operator", now: NOW,
      model: fakeModel({ reply: "记下了", action: "remember", step: "", remember: "孟浩负责落地页开发" })
    });
    expect(remembered.memory).toMatchObject({ content: "孟浩负责落地页开发", authority: "user_explicit" });
    const jump = await onboardingSay(db, { text: "帮我接一下飞书", actor: "operator", model: fakeModel({ reply: "好", action: "goto_step", step: "messages", remember: "" }) });
    expect(jump).toMatchObject({ action: "goto_step", step: "messages", memory: null });
  });

  test("api: progress, steps, managed executors and missing model", async () => {
    const { db } = await fixture();
    const router = createDefaultRouter({ database: db });
    const call = async (path: string, init: RequestInit = {}) => {
      const response = await router.handle(new Request(`http://127.0.0.1:3008${path}`, { ...init, headers: { "content-type": "application/json", ...(init.headers ?? {}) } }));
      return { status: response.status, body: await response.json() as Record<string, any> };
    };
    expect((await call("/api/pi/onboarding")).body).toMatchObject({ phase: "new", current_step: "tools" });
    expect((await call("/api/pi/onboarding/steps/tools", { method: "POST", body: JSON.stringify({ status: "skipped" }) })).body.current_step).toBe("know");
    expect((await call("/api/pi/onboarding/steps/know", { method: "POST", body: JSON.stringify({ status: "skipped" }) })).body.current_step).toBe("messages");
    expect((await call("/api/pi/onboarding/steps/bogus", { method: "POST", body: JSON.stringify({ status: "done" }) })).status).toBe(400);
    expect((await call("/api/pi/onboarding/steps/messages", { method: "POST", body: JSON.stringify({ status: "maybe" }) })).status).toBe(400);
    expect((await call("/api/pi/onboarding/dismiss", { method: "POST", body: "{}", headers: { "x-xuanwu-managed-execution": "1" } })).status).toBe(403);
    expect((await call("/api/pi/onboarding/dismiss", { method: "POST", body: "{}" })).body.phase).toBe("dismissed");
    expect((await call("/api/pi/onboarding/say", { method: "POST", body: JSON.stringify({ text: " " }) })).status).toBe(400);
    expect((await call("/api/pi/onboarding/know/accept", { method: "POST", body: JSON.stringify({ about: [] }) })).status).toBe(409);
    expect((await call("/api/pi/onboarding/report")).body.report).toMatchObject({ new_messages: 0 });
  });
});
