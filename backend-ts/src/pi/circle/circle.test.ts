import { describe, expect, test } from "bun:test";
import { mkdir, mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openDatabase } from "../../db/database.ts";
import { saveProjectProfile } from "../../db/repositories/projectProfiles.ts";
import { createProject } from "../../db/repositories/projects.ts";
import { createDefaultRouter } from "../../http/server.ts";
import { useDatabaseCleanup } from "../../testing/harness.ts";
import { ingestInboxEvent } from "../inbox/inboxIngest.ts";
import { rememberInferredMemory } from "../memory/inferredMemory.ts";
import { editField, emptyFields, mergeDraft } from "../projectProfile/profileFields.ts";
import { circlePeople, circleProjects } from "./circleView.ts";

// 圈子（personal-agent-experience 5.3）。全部为构造数据。
const trackDatabase = useDatabaseCleanup();
const AT = "2026-11-05T08:00:00.000Z";

async function fixture() {
  const root = await mkdtemp(join(tmpdir(), "xuanwu-circle-"));
  const db = await openDatabase({ stateDir: join(root, "state") }).then(trackDatabase);
  await mkdir(join(root, "acme-web"));
  createProject(db, { id: "acme-web", name: "acme-web", cwd: join(root, "acme-web") });
  let fields = mergeDraft(emptyFields(), {
    summary: { value: "官网前端", confidence: "medium", evidence: [] },
    aliases: { value: ["官网"], confidence: "medium", evidence: [] },
    people: { value: [{ name: "甲", role: "落地页" }], confidence: "medium", evidence: [] }
  }, AT).fields;
  fields = editField(fields, "aliases", "官网，落地页", AT);
  saveProjectProfile(db, "acme-web", { fields, drafted_at: AT }, new Date(AT));
  ingestInboxEvent(db, {
    type: "event", id: "m1", occurred_at: AT, chat: { key: "c1", type: "direct", label: "甲" }, thread_key: "",
    sender: { key: "u-jia", name: "甲 Jia" }, is_self: false, text: "上 dev 吧", truncated: false, reply_target: { chat: "c1" }, hints: {}, url: ""
  }, { source: "demo-im", now: new Date(AT) });
  const chatId = Number(db.sqlite.query<{ id: number }, []>("select id from inbox_chats limit 1").get()?.id);
  rememberInferredMemory(db, { source: "demo-im", inboxChatID: chatId, senders: ["u-jia"], now: new Date(AT) },
    [{ text: "甲负责落地页开发", kind: "person_fact", about: "u-jia", confidence: "medium" }]);
  return db;
}

describe("圈子", () => {
  test("projects list what Pi guessed (not what you confirmed) and people link to projects by name", async () => {
    const db = await fixture();
    const [project] = circleProjects(db);
    expect(project).toMatchObject({ project_id: "acme-web", guessed: ["summary", "people"], chats: 0, recent: [] });
    const [person] = circlePeople(db);
    expect(person).toMatchObject({
      name: "甲 Jia", chats: 1, messages: 1, memories: [{ content: "甲负责落地页开发", confirmed: false }],
      projects: [{ project_id: "acme-web", role: "落地页" }]
    });
  });

  test("api: confirm all guesses, managed executors are refused", async () => {
    const db = await fixture();
    const router = createDefaultRouter({ database: db });
    const call = async (path: string, init: RequestInit = {}) => {
      const response = await router.handle(new Request(`http://127.0.0.1:3008${path}`, { ...init, headers: { "content-type": "application/json", ...(init.headers ?? {}) } }));
      return { status: response.status, body: await response.json() as Record<string, any> };
    };
    expect((await call("/api/circle/projects")).body).toMatchObject({ needing_profile: 0 });
    expect((await call("/api/circle/projects/acme-web/confirm-guesses", { method: "POST", headers: { "x-xuanwu-managed-execution": "1" } })).status).toBe(403);
    const confirmed = await call("/api/circle/projects/acme-web/confirm-guesses", { method: "POST" });
    expect(confirmed.body.confirmed).toEqual(["summary", "people"]);
    expect((await call("/api/circle/projects")).body.projects[0].guessed).toEqual([]);
    expect((await call("/api/circle/projects/nope/confirm-guesses", { method: "POST" })).status).toBe(404);
    expect((await call("/api/circle/people")).body.people).toHaveLength(1);
  });
});
