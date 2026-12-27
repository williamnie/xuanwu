import { expect, test } from "bun:test";
import { bench } from "./exam/bench.ts";
import { readSubjects, writeSubject } from "./subjectRoutes.ts";

test("断网丢请求后只由原配对设备查回执或作废，迟到的原请求不再生效", async () => {
  const lab = await bench();
  try {
    const owner = { actor: "device:a", device: { id: "a", name: "甲" }, current: () => true };
    const other = { ...owner, actor: "device:b", device: { id: "b", name: "乙" } };
    const close = { op: "closeUnreceived", subjectKey: "todo:new", requestId: "lost-request" };
    const create = { ...close, op: "todo", version: "0", patch: { op: "create", title: "记一个" } };
    const send = (args: object, actor = owner) => writeSubject(lab.core, args, actor);
    const expected = { requestId: close.requestId, subjectKey: close.subjectKey, state: "rejected" };
    expect((await writeSubject(lab.core, close, { actor: "web", current: () => true })).status).toBe(403);
    expect(await (await send(close)).json()).toEqual(expected);
    await lab.reboot();
    const url = new URL("http://localhost/api/app/subject-receipt?requestId=lost-request");
    expect(await (await readSubjects(lab.core, "subject-receipt", url, owner)).json()).toEqual(expected);
    expect(await (await send(close)).json()).toEqual(expected);
    expect((await send({ ...close, subjectKey: "todo:1" })).status).toBe(409);
    expect((await send(create)).status).toBe(409);
    expect(lab.core.store.all("select * from todos")).toHaveLength(0);
    const applied = await (await send(create, other)).json();
    expect(applied.state).toBe("applied");
    expect(await (await send(close, other)).json()).toEqual(applied);
    expect(lab.core.store.all("select * from todos")).toHaveLength(1);
  } finally { lab.dispose(); }
});

test("撤回没收到的表单不适用于推送或部署请求", async () => {
  const lab = await bench();
  try {
    const owner = { actor: "device:a", device: { id: "a", name: "甲" }, current: () => true };
    const close = { op: "closeUnreceived", subjectKey: "delivery:" + crypto.randomUUID(), requestId: "effect-plan" };
    expect((await writeSubject(lab.core, close, owner)).status).toBe(400);
    expect(lab.core.store.all("select * from owner_requests")).toHaveLength(0);
    expect((await writeSubject(lab.core, { ...close, subjectKey: close.subjectKey + ":prepare" }, owner)).status).toBe(200);
  } finally { lab.dispose(); }
});
