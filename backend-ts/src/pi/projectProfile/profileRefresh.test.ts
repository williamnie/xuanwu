import { describe, expect, test } from "bun:test";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openDatabase } from "../../db/database.ts";
import { createPiMemoryItem } from "../../db/repositories/pi/memoryItems.ts";
import { createProject } from "../../db/repositories/projects.ts";
import { useDatabaseCleanup } from "../../testing/harness.ts";
import type { TriageModel } from "../inbox/triageRunner.ts";
import { draftProjectProfile } from "./profileDraft.ts";
import { PROFILE_REFRESH_MIN_AGE_MS, refreshStaleProfiles } from "./profileRefresh.ts";

const trackDatabase = useDatabaseCleanup();
const T0 = Date.parse("2026-12-10T00:00:00.000Z");

async function fixture() {
  const root = await mkdtemp(join(tmpdir(), "xuanwu-profile-refresh-"));
  const repo = join(root, "acme-web");
  await Bun.$`mkdir -p ${repo}`.quiet();
  await writeFile(join(repo, "README.md"), "# Acme Web\n");
  const db = await openDatabase({ stateDir: join(root, "state") }).then(trackDatabase);
  const project = createProject(db, { id: "acme-web", name: "Acme Web", cwd: repo });
  return { db, project, cleanup: () => rm(root, { recursive: true, force: true }) };
}

describe("profileRefresh (48h business-signal refresh)", () => {
  test("records baseline on first run, ignores small noise, and refreshes after 48h when memory delta reaches threshold", async () => {
    const { db, project, cleanup } = await fixture();
    try {
      let calls = 0;
      const model: TriageModel = async () => {
        calls += 1;
        return { output: { summary: { value: "Acme Web 工作台", confidence: "high", evidence: ["E1"] } }, model: "fake/profile" };
      };
      await draftProjectProfile(db, project, { model, now: () => new Date(T0) });
      expect(calls).toBe(1);

      // 首次扫描只记录基线，不刷新
      expect(await refreshStaleProfiles(db, { model, now: new Date(T0 + PROFILE_REFRESH_MIN_AGE_MS + 1000) })).toEqual([]);
      expect(calls).toBe(1);

      // 只加 1 条记忆（低于阈值 3）：即使超过 48h 也不刷新
      createPiMemoryItem(db, { id: "m1", scope: "project", scope_id: project.id, kind: "project_fact", content: "事实 1" });
      expect(await refreshStaleProfiles(db, { model, now: new Date(T0 + PROFILE_REFRESH_MIN_AGE_MS + 2000) })).toEqual([]);
      expect(calls).toBe(1);

      // 补足到 3 条新记忆，但未满 48h：仍不刷新
      createPiMemoryItem(db, { id: "m2", scope: "project", scope_id: project.id, kind: "project_fact", content: "事实 2" });
      createPiMemoryItem(db, { id: "m3", scope: "project", scope_id: project.id, kind: "project_fact", content: "事实 3" });
      expect(await refreshStaleProfiles(db, { model, now: new Date(T0 + PROFILE_REFRESH_MIN_AGE_MS - 60_000) })).toEqual([]);
      expect(calls).toBe(1);

      // 满 48h 且新记忆达到阈值：触发刷新
      expect(await refreshStaleProfiles(db, { model, now: new Date(T0 + PROFILE_REFRESH_MIN_AGE_MS + 60_000) })).toEqual([project.id]);
      expect(calls).toBe(2);

      // 刷新后基线已更新，再跑不会重复刷
      expect(await refreshStaleProfiles(db, { model, now: new Date(T0 + PROFILE_REFRESH_MIN_AGE_MS * 2 + 120_000) })).toEqual([]);
      expect(calls).toBe(2);
    } finally {
      db.close();
      await cleanup();
    }
  });
});
