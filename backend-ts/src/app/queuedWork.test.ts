import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { createTestFixture } from "../http/work/runApi.testFixture.ts";
import { projectAppFeed } from "./feedProjection.ts";
import { checkAppContract } from "./appContract.ts";

const fixture = createTestFixture();

test("one live run and three queued works have separate counts and labels", async () => {
  const db = await fixture.openFixtureDatabase();
  fixture.insertProject(db, "queued-work");
  const running = fixture.insertIssue(db, "queued-work", "running", "in_progress");
  fixture.insertRun(db, running, "in_progress", { startedAt: fixture.timestamp(0) });
  for (const title of ["queued-a", "queued-b", "queued-c"]) {
    fixture.insertIssue(db, "queued-work", title, "todo");
  }
  const page = projectAppFeed(db).page;
  expect(page.status).toMatchObject({ waiting: 0, running: 1, queued: 3 });
  const cards = page.items.flatMap(item => item.type === "card" ? [item.card] : []);
  expect(cards.filter(card => card.label === "排队中")).toHaveLength(3);
  expect(cards.every(card => card.kind === "running" && card.tone === "run")).toBe(true);
  expect(checkAppContract("app.feed_page.v1", page)).toEqual([]);
});

test("todo with a live latest run remains running; a finished latest run is queued", async () => {
  const db = await fixture.openFixtureDatabase();
  fixture.insertProject(db, "queued-work");
  for (const status of ["in_progress", "recovering", "failed"]) {
    const issue = fixture.insertIssue(db, "queued-work", status, "todo");
    const runID = fixture.insertRun(db, issue, status === "recovering" ? "in_progress" : status, { startedAt: fixture.timestamp(0) });
    if (status === "recovering") {
      db.sqlite.run(`insert into run_attempts
        (attempt_id, run_id, issue_run_id, sequence, kind, status, provider, created_at, updated_at)
        values (?, ?, ?, 2, 'recovery', 'created', 'codex', ?, ?)`,
        [`${runID}~attempt:2`, runID, runID.replace("xw:run:issue_runs:", ""), fixture.timestamp(1), fixture.timestamp(1)]);
    }
  }
  const page = projectAppFeed(db).page;
  expect(page.status).toMatchObject({ running: 2, queued: 1 });
  const cards = page.items.flatMap(item => item.type === "card" ? [item.card] : []);
  expect(cards.find(card => card.headline === "failed")?.label).toBe("排队中");
  expect(cards.filter(card => card.label === "在跑")).toHaveLength(2);
});

test("queued status is optional, nonnegative and shared with mobile", () => {
  expect(checkAppContract("app.status.v1", { waiting: 0, running: 1 })).toEqual([]);
  expect(checkAppContract("app.status.v1", { waiting: 0, running: 1, queued: 3 })).toEqual([]);
  expect(checkAppContract("app.status.v1", { waiting: 0, running: 1, queued: -1 })).not.toEqual([]);
  const page = JSON.parse(readFileSync(new URL("../../../mobile/contract/fixtures/queued_page.json", import.meta.url), "utf8"));
  expect(checkAppContract("app.feed_page.v1", page)).toEqual([]);
});
