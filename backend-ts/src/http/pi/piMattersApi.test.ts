import { describe, expect, test } from "bun:test";
import { createActionProposal, getActionProposal } from "../../db/repositories/pi/actionProposals.ts";
import { upsertInboxChat } from "../../db/repositories/inbox/inboxChats.ts";
import {
  addMatterIntent,
  appendMatterEvent,
  createMatter,
  linkEntity,
  mergeMatters,
  pendingMatterEvents,
  readMatterView,
  setMatterStatus
} from "../../pi/matters/matterStore.ts";
import { insertIssue, insertProject, useTestDatabase } from "../../testing/harness.ts";
import { createRouter } from "../router.ts";
import { registerPiMattersRoutes } from "./piMattersApi.ts";

const open = useTestDatabase("matters-api-");

describe("matters API", () => {
  test("lists open matters with draft counts and reads hydrated drafts/issues through a merge", async () => {
    const db = await open();
    const router = createRouter();
    registerPiMattersRoutes(router, { database: db });
    insertProject(db, "demo");
    const issueId = insertIssue(db, { project_id: "demo", title: "合入并部署 Dev", status: "in_progress" });
    const chat = upsertInboxChat(db, { source: "dingtalk", chat_key: "c1", chat_type: "direct", label: "孟浩" });
    const proposal = createActionProposal(db, {
      id: "prop-draft-1",
      skill_run_id: "sr-1",
      origin: "inbox",
      summary: "回复孟浩",
      source_item_ids: [`inbox_chat:${chat.id}`],
      evidence_refs: [],
      actions: [{ id: "a1", type: "message.reply_draft", summary: "回复", payload: { source_kind: "inbox", inbox_chat_id: chat.id, draft: "还没部署完成" } }]
    });

    const keep = createMatter(db, { title: "部署 Dev", originKind: "inbox_chat", projectId: "demo" });
    const dup = createMatter(db, { title: "重复", originKind: "issue" });
    const done = createMatter(db, { title: "已结", originKind: "owner_chat" });
    setMatterStatus(db, done.id, "done");
    addMatterIntent(db, { matterId: keep.id, kind: "original", requester: "dingtalk:mh", rawQuote: "部署 dev", sourceText: "合到 app-dev 部署 dev 看看" });
    linkEntity(db, { matterId: dup.id, entityType: "issue", entityId: issueId, role: "execution" });
    linkEntity(db, { matterId: keep.id, entityType: "pi_action_proposal", entityId: proposal.id, role: "draft" });
    appendMatterEvent(db, { matterId: keep.id, kind: "fact_changed", dedupeKey: "fact:1" });
    mergeMatters(db, dup.id, keep.id);

    const list = await (await router.handle(new Request("http://x/api/pi/matters"))).json() as {
      matters: Array<{ id: number; draft_count: number; stale_draft_count: number; intent_preview: string }>;
    };
    expect(list.matters.map((matter) => matter.id)).toEqual([keep.id]);
    expect(list.matters[0]?.draft_count).toBe(1);
    expect(list.matters[0]?.stale_draft_count).toBe(1);
    expect(list.matters[0]?.intent_preview).toBe("部署 dev");

    const all = await (await router.handle(new Request("http://x/api/pi/matters?all=1"))).json() as { matters: unknown[] };
    expect(all.matters).toHaveLength(2);

    const view = await (await router.handle(new Request(`http://x/api/pi/matters/${dup.id}`))).json() as {
      matter: {
        id: number;
        intents: unknown[];
        links: Array<{ entity_id: string }>;
        drafts: Array<{ entity_id: string; stale: boolean; sendable: boolean; content: string }>;
        issues: Array<{ id: number; title: string; status: string; project_id: string }>;
      };
    };
    expect(view.matter.id).toBe(keep.id);
    expect(view.matter.intents).toHaveLength(1);
    expect(view.matter.issues).toEqual([{ id: issueId, title: "合入并部署 Dev", status: "in_progress", project_id: "demo" }]);
    expect(view.matter.drafts).toHaveLength(1);
    expect(view.matter.drafts[0]!).toMatchObject({ entity_id: "prop-draft-1", stale: true, sendable: false, content: "还没部署完成" });
    expect((await router.handle(new Request("http://x/api/pi/matters/999"))).status).toBe(404);
    expect((await router.handle(new Request("http://x/api/pi/matters/abc"))).status).toBe(400);
  });

  test("supports amend, status transition with pending event settlement, and voiding drafts", async () => {
    const db = await open();
    const router = createRouter();
    registerPiMattersRoutes(router, { database: db });
    const matter = createMatter(db, { title: "比价买电脑", originKind: "owner_chat" });
    setMatterStatus(db, matter.id, "done");

    // 1. POST /amend 重新打开已结事项并挂 owner_amended 待决事件
    const amendResp = await router.handle(new Request(`http://x/api/pi/matters/${matter.id}/amend`, {
      method: "POST",
      headers: { "content-type": "application/json", "x-runner-actor": "user:xiaobei" },
      body: JSON.stringify({ text: "预算放宽到两万二，优先 32GB 内存" })
    }));
    expect(amendResp.status).toBe(200);
    const afterAmend = readMatterView(db, matter.id)!;
    expect(afterAmend.status).toBe("open");
    expect(afterAmend.intents.some((i) => i.kind === "owner_amendment" && i.source_ref.startsWith("app:"))).toBe(true);
    expect(pendingMatterEvents(db).some((e) => e.matter_id === matter.id && e.kind === "owner_amended")).toBe(true);

    // 2. POST /status=done 写入 owner_status 并把 pending 事件 settle 成 decided
    const doneResp = await router.handle(new Request(`http://x/api/pi/matters/${matter.id}/status`, {
      method: "POST",
      headers: { "content-type": "application/json", "x-runner-actor": "user:xiaobei" },
      body: JSON.stringify({ status: "done", reason: "已下单" })
    }));
    expect(doneResp.status).toBe(200);
    expect(pendingMatterEvents(db).filter((e) => e.matter_id === matter.id)).toHaveLength(0);
    expect(readMatterView(db, matter.id)!.events.some((e) => e.kind === "owner_status")).toBe(true);

    // 3. POST /status=open 只重开，不 settle 新挂的 pending 事件
    appendMatterEvent(db, { matterId: matter.id, kind: "new_message", needsDecision: true, dedupeKey: "msg:reopen:1" });
    const reopenResp = await router.handle(new Request(`http://x/api/pi/matters/${matter.id}/status`, {
      method: "POST",
      headers: { "content-type": "application/json", "x-runner-actor": "user:xiaobei" },
      body: JSON.stringify({ status: "open" })
    }));
    expect(reopenResp.status).toBe(200);
    expect(pendingMatterEvents(db).some((e) => e.matter_id === matter.id && e.kind === "new_message")).toBe(true);

    // 4. POST /drafts/void 作废草稿
    const proposal = createActionProposal(db, {
      id: "prop-void-1",
      skill_run_id: "sr-void",
      origin: "inbox",
      summary: "草稿",
      source_item_ids: ["inbox_chat:1"],
      evidence_refs: [],
      actions: [{ id: "a1", type: "message.reply_draft", summary: "回复", payload: { draft: "旧草稿" } }]
    });
    linkEntity(db, { matterId: matter.id, entityType: "pi_action_proposal", entityId: proposal.id, role: "draft" });
    const voidResp = await router.handle(new Request(`http://x/api/pi/matters/${matter.id}/drafts/void`, {
      method: "POST",
      headers: { "content-type": "application/json", "x-runner-actor": "user:xiaobei" },
      body: JSON.stringify({ entity_type: "pi_action_proposal", entity_id: proposal.id, reason: "不需要发了" })
    }));
    expect(voidResp.status).toBe(200);
    expect(getActionProposal(db, proposal.id)?.status).toBe("rejected");
  });
});
