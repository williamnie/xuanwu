import { test, expect } from "bun:test";
import { subjectsOf } from "../subjects.ts";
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

test("R30 手动处理未知动作不伪造成功，另一端旧版本不能覆盖，冷启动仍收起", async () => {
  const lab = await bench(), owner = { actor: "web", current: () => true };
  try {
    const at = lab.clock.now();
    const id = lab.core.store.insert("grants", { kind: "once", action: "send_message", state: "unclear",
      args: JSON.stringify({ to: "张三", text: "待核实的正文" }), created_at: at, updated_at: at });
    const rows = async () => (await (await readSubjects(lab.core, "subjects", new URL("http://local/subjects?view=unknownActions"), owner)).json() as any).rows;
    const [row] = await rows();
    const before = subjectsOf(lab.core).snapshotVersion;
    expect(row).toMatchObject({ subjectKey: "action:A" + id, disposition: "open" });
    expect(row.title).toContain("张三");
    expect(row.title).not.toContain("待核实的正文");
    const body = { op: "ackUnknown", subjectKey: row.subjectKey, version: row.version, requestId: "handled-001", reason: "handled" };
    expect((await writeSubject(lab.core, body, owner)).status).toBe(200);
    expect(subjectsOf(lab.core).snapshotVersion).not.toBe(before);
    expect((await writeSubject(lab.core, { ...body, requestId: "handled-002", reason: "open" }, owner)).status).toBe(409);
    await lab.reboot();
    expect((await rows())[0].disposition).toBe("handled");
    expect(lab.state(id)).toBe("unclear");
    lab.core.store.run("update grants set state='done' where id=?", id);
    expect(await rows()).toEqual([]);
  } finally { lab.dispose(); }
});
