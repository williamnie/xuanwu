import { expect, test } from "bun:test";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { useTempDirs, useTestDatabase } from "../testing/harness.ts";
import { piConversationDetail } from "../http/pi/piConversationTranscript.ts";
import type { PiConversation } from "../db/repositories/pi.ts";
import { APP_NOTICE_CUSTOM_TYPE, syncAppNoticesIntoSession, type SessionEntryLike } from "./appNoticeSessionSync.ts";

const openDatabase = useTestDatabase("xuanwu-app-notice-");
const tempDir = useTempDirs("xuanwu-app-notice-session-");

function addAppMessage(db: Awaited<ReturnType<typeof openDatabase>>, id: string, role: string, text: string, at: string) {
  db.sqlite.run("insert into app_messages values(?,?,?,?)", [id, role, text, at]);
}

function fakeSession(entries: SessionEntryLike[]) {
  const sent: Array<{ customType: string; content: string; details: { app_message_id: string; text: string } }> = [];
  return {
    sent,
    sessionManager: { getEntries: () => entries },
    async sendCustomMessage(message: (typeof sent)[number] & { display: boolean }) {
      sent.push(message);
      entries.push({ type: "custom_message", customType: message.customType, details: message.details, timestamp: new Date().toISOString() });
    }
  };
}

const TURN = "5b1f0c1e-0000-4000-8000-000000000001";

test("issue-done notices written only to the phone feed reach the next mobile turn once", async () => {
  const db = await openDatabase();
  addAppMessage(db, `${TURN}:0`, "user", "看下 1179", "2026-11-30T02:40:00.000Z");
  addAppMessage(db, `${TURN}:1`, "xuanwu", "好的", "2026-11-30T02:40:05.000Z");
  addAppMessage(db, "contact:old", "xuanwu", "很久以前的提醒", "2026-11-29T00:00:00.000Z");
  addAppMessage(db, "contact:issue-1179", "xuanwu", "#1179 修复胡微微私聊补历史 做完了", "2026-11-30T02:55:00.000Z");
  const session = fakeSession([
    { type: "message", timestamp: "2026-11-30T02:40:05.000Z" }
  ]);

  expect(await syncAppNoticesIntoSession(db, session)).toBe(1);
  expect(session.sent[0]!.customType).toBe(APP_NOTICE_CUSTOM_TYPE);
  expect(session.sent[0]!.content).toContain("#1179 修复胡微微私聊补历史 做完了");
  expect(session.sent[0]!.content).toContain("主动发到手机对话");
  expect(session.sent[0]!.details.app_message_id).toBe("contact:issue-1179");

  // 已补过的不再补；之后新来的照补。
  expect(await syncAppNoticesIntoSession(db, session)).toBe(0);
  addAppMessage(db, "contact:issue-1180", "xuanwu", "#1180 部署完成", "2026-11-30T03:10:00.000Z");
  expect(await syncAppNoticesIntoSession(db, session)).toBe(1);
  expect(session.sent[1]!.details.text).toBe("#1180 部署完成");
});

test("web transcript of the mobile conversation shows synced and pending phone notices", async () => {
  const db = await openDatabase();
  const file = join(await tempDir(), "xuanwu-mobile.jsonl");
  writeFileSync(file, [
    { type: "message", id: "m1", timestamp: "2026-11-30T02:40:00.000Z", message: { role: "user", content: "看下 1179" } },
    { type: "custom_message", id: "n1", customType: APP_NOTICE_CUSTOM_TYPE, content: "[前缀]\n#1178 做完了", display: true,
      timestamp: "2026-11-30T02:41:00.000Z", details: { app_message_id: "contact:issue-1178", created_at: "2026-11-30T02:41:00.000Z", text: "#1178 做完了" } }
  ].map(row => JSON.stringify(row)).join("\n") + "\n");
  addAppMessage(db, "contact:issue-1178", "xuanwu", "#1178 做完了", "2026-11-30T02:41:00.000Z");
  addAppMessage(db, "contact:issue-1179", "xuanwu", "#1179 做完了", "2026-11-30T02:55:00.000Z");
  const conversation: PiConversation = {
    id: "xuanwu-mobile", project_id: "", pi_agent_id: "runner-default", title: "手机上的玄武", status: "active",
    session_file: file, pi_session_id: "s1", created_at: "2026-11-30T00:00:00.000Z", updated_at: "2026-11-30T00:00:00.000Z"
  };

  const transcript = (await piConversationDetail(conversation, db)).transcript;
  expect(transcript.map(item => [item.role, item.text])).toEqual([
    ["user", "看下 1179"],
    ["assistant", "#1178 做完了"],
    ["assistant", "#1179 做完了"]
  ]);
  // 其他会话不混入手机信息流。
  expect((await piConversationDetail({ ...conversation, id: "other" }, db)).transcript).toHaveLength(2);
});
