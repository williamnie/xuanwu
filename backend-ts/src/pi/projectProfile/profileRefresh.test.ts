import { expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { mkdir, mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openDatabase } from "../../db/database.ts";
import { getProjectProfile, saveProjectProfile } from "../../db/repositories/projectProfiles.ts";
import { createProject, getProject } from "../../db/repositories/projects.ts";
import { useDatabaseCleanup } from "../../testing/harness.ts";
import type { TriageModel } from "../inbox/triageRunner.ts";
import { draftProjectProfile } from "./profileDraft.ts";
import { confirmField } from "./profileFields.ts";
import { refreshStaleProfiles } from "./profileRefresh.ts";

// 项目介绍在后台跟着仓库变（personal-agent-experience 5.3）。临时 git 仓库与假模型。
const trackDatabase = useDatabaseCleanup();
const git = (repo: string, ...args: string[]) => spawnSync("git", ["-C", repo, "-c", "user.email=t@example.test", "-c", "user.name=t", ...args]);

test("a new commit after the last draft (older than 12h) redrafts; confirmed fields only get a suggestion", async () => {
  const root = await mkdtemp(join(tmpdir(), "xuanwu-profile-refresh-"));
  const repo = join(root, "acme-web");
  await mkdir(repo);
  await writeFile(join(repo, "README.md"), "# Acme Web\n官网\n");
  spawnSync("git", ["init", "-q", repo]);
  git(repo, "add", "."); git(repo, "commit", "-qm", "init");
  const db = await openDatabase({ stateDir: join(root, "state") }).then(trackDatabase);
  createProject(db, { id: "acme-web", name: "acme-web", cwd: repo });
  let summary = "官网前端";
  const model: TriageModel = async (request) => {
    const evidence = /E1/.test(request.userPrompt) ? ["E1"] : [];
    return { output: { summary: { value: summary, confidence: "medium", evidence } }, model: "fake" };
  };
  const t0 = new Date("2026-11-01T00:00:00.000Z");
  await draftProjectProfile(db, getProject(db, "acme-web")!, { model, now: () => t0 });
  const profile = getProjectProfile(db, "acme-web")!;
  saveProjectProfile(db, "acme-web", { fields: confirmField(profile.fields, "summary", t0.toISOString()) }, t0);

  expect(await refreshStaleProfiles(db, { model, now: new Date("2026-11-01T01:00:00.000Z") })).toEqual([]); // 第一次只记指纹
  await writeFile(join(repo, "deploy.sh"), "#!/bin/sh\n./deploy dev\n");
  git(repo, "add", "."); git(repo, "commit", "-qm", "deploy");
  summary = "官网与落地页前端";
  expect(await refreshStaleProfiles(db, { model, now: new Date("2026-11-01T02:00:00.000Z") })).toEqual([]); // 距上次起草不到 12 小时
  expect(await refreshStaleProfiles(db, { model, now: new Date("2026-11-01T13:00:00.000Z") })).toEqual(["acme-web"]);
  const after = getProjectProfile(db, "acme-web")!;
  expect(after.fields.summary.value).toBe("官网前端");
  expect(after.fields.summary.suggestion?.value).toBe("官网与落地页前端");
  expect(await refreshStaleProfiles(db, { model, now: new Date("2026-11-02T13:00:00.000Z") })).toEqual([]); // 指纹没变
  expect(await refreshStaleProfiles(db, { now: new Date("2026-11-03T13:00:00.000Z") })).toEqual([]); // 没有模型不跑
});
