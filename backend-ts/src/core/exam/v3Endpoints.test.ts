import { test, expect } from "bun:test";
import { bench } from "./bench.ts";
import { issuesPackage } from "../packages/issues/issues.ts";
import { readSubjects, writeSubject } from "../subjectRoutes.ts";

test("R38 看板进度直读不需要同步、发信或派活", async () => {
  const lab = await bench();
  try {
    const pack = issuesPackage({ dir: lab.dir, now: () => lab.clock.now(), home: () => lab.dir, own: () => undefined });
    lab.core.plug(pack);
    await pack.page!.press({ act: "create", project: lab.dir, goal: "部署 DEV", queue: false });
    const before = lab.core.store.all("select * from inbox");
    expect(pack.peekIssue!(1)?.status).toBe("triage");
    expect(pack.peekIssue!(50)).toBeUndefined();
    expect(lab.core.store.all("select * from inbox")).toEqual(before);
    expect(lab.core.store.all("select * from jobs")).toEqual([]);
  } finally { lab.dispose(); }
});

test("R32 会话纠正走主人收据，断线重交只应用一次，失效入口不读写", async () => {
  const lab = await bench();
  try {
    const { core } = lab, owner = { actor: "web", current: () => true };
    let applied = 0;
    const body = { op: "correctSession", reason: "ignore", requestId: "test-session-1",
      subjectKey: "card:agent_session:session:" + "a".repeat(64), version: "b".repeat(64) };
    Object.assign(core.snoozes, {
      correctSession: () => { applied++; return { reason: "ignore" }; },
      sessionCorrections: () => [{ reason: "ignore" }],
    });
    for (let i = 0; i < 2; i++) expect((await writeSubject(core, body, owner)).status).toBe(200);
    expect(applied).toBe(1);
    expect((await writeSubject(core, { ...body, reason: "undo" }, owner)).status).toBe(409);
    const url = new URL("http://local/subjects?view=sessionCorrections");
    expect(await (await readSubjects(core, "subjects", url, owner)).json()).toEqual({ rows: [{ reason: "ignore" }] });
    const lost = { ...owner, current: () => false };
    expect((await readSubjects(core, "subjects", url, lost)).status).toBe(401);
    expect((await writeSubject(core, body, lost)).status).toBe(401);
  } finally { lab.dispose(); }
});
