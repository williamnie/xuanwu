import { describe, expect, test } from "bun:test";
import { useTestDatabase } from "../../testing/harness.ts";
import {
  addMatterIntent, appendMatterEvent, claimRedispatch, clearDraftStale, createMatter, draftStaleness, linkEntity, listMatters,
  matterForEntity, MatterError, mergeMatters, pendingMatterEvents, readMatterView, setMatterStatus, settleMatterEvent
} from "./matterStore.ts";

const open = useTestDatabase("matters-");
const NOW = new Date("2026-12-05T12:00:00Z");
const MESSAGE = "孟浩：三个分支都推了，codex/tools-cta 937945b，合到 app-dev 部署 dev 看看";

describe("matter intents", async () => {
  test("keep the requester's exact words and refuse rewrites", async () => {
    const db = await open();
    const matter = createMatter(db, { title: "孟浩三个分支", originKind: "inbox_chat", originRef: "2", now: NOW });
    expect(addMatterIntent(db, { matterId: matter.id, kind: "original", requester: "dingtalk:mh", rawQuote: "核对三个分支是否收到", sourceText: MESSAGE })).toBeNull();
    const intent = addMatterIntent(db, {
      matterId: matter.id, kind: "original", requester: "dingtalk:mh", rawQuote: "合到 app-dev 部署 dev 看看", sourceText: MESSAGE,
      doneCriteria: ["三个提交进入 app-dev", "Dev 部署成功并能看到改动"], sourceRef: "external_event:91"
    })!;
    expect(intent).toMatchObject({ kind: "original", raw_quote: "合到 app-dev 部署 dev 看看" });
    expect(intent.done_criteria).toHaveLength(2);
    expect(() => db.sqlite.run("update matter_intents set raw_quote = '核对收到' where id = ?", [intent.id])).toThrow(/append-only/);
    expect(() => db.sqlite.run("delete from matter_intents where id = ?", [intent.id])).toThrow(/append-only/);
  });

  test("only the owner can amend, and an amendment resets the redispatch budget", async () => {
    const db = await open();
    const matter = createMatter(db, { title: "部署", originKind: "owner_chat" });
    expect(claimRedispatch(db, matter.id)).toBe(true);
    expect(claimRedispatch(db, matter.id)).toBe(false);
    const said = "这很明显是要合并到app-dev分支部署到dev环境啊";
    expect(() => addMatterIntent(db, { matterId: matter.id, kind: "owner_amendment", requester: "dingtalk:mh", rawQuote: said, sourceText: said })).toThrow(MatterError);
    addMatterIntent(db, { matterId: matter.id, kind: "owner_amendment", requester: "owner", rawQuote: said, sourceText: said });
    expect(claimRedispatch(db, matter.id)).toBe(true);
  });
});

describe("matter links and events", async () => {
  test("an entity belongs to one matter", async () => {
    const db = await open();
    const a = createMatter(db, { title: "A", originKind: "issue" });
    const b = createMatter(db, { title: "B", originKind: "issue" });
    linkEntity(db, { matterId: a.id, entityType: "issue", entityId: 1216, role: "execution" });
    expect(linkEntity(db, { matterId: a.id, entityType: "issue", entityId: "1216", role: "execution" }).matter_id).toBe(a.id);
    expect(() => linkEntity(db, { matterId: b.id, entityType: "issue", entityId: 1216, role: "execution" })).toThrow(/already belongs/);
    expect(matterForEntity(db, "issue", 1216)).toBe(a.id);
    expect(matterForEntity(db, "issue", 9)).toBeNull();
  });

  test("events dedupe, and a fact change marks drafts stale in the same write", async () => {
    const db = await open();
    const matter = createMatter(db, { title: "部署 Dev", originKind: "inbox_chat" });
    linkEntity(db, { matterId: matter.id, entityType: "pi_action_proposal", entityId: "draft-1", role: "draft" });
    linkEntity(db, { matterId: matter.id, entityType: "issue", entityId: 1217, role: "execution" });
    const first = appendMatterEvent(db, { matterId: matter.id, kind: "issue_accepted", dedupeKey: "issue:1217:accepted:fp1", payload: { result_summary: "已部署 Dev" }, needsDecision: true, now: NOW });
    expect(first).toMatchObject({ inserted: true, staled: 1 });
    expect(appendMatterEvent(db, { matterId: matter.id, kind: "issue_accepted", dedupeKey: "issue:1217:accepted:fp1", needsDecision: true }).inserted).toBe(false);
    expect(draftStaleness(db, "pi_action_proposal", "draft-1")).toEqual({ stale: true, reason: "issue_accepted" });
    expect(draftStaleness(db, "issue", 1217).stale).toBe(false);
    expect(pendingMatterEvents(db).map((event) => event.id)).toEqual([first.event.id]);
    expect(settleMatterEvent(db, first.event.id, "decided")).toBe(true);
    expect(settleMatterEvent(db, first.event.id, "fallback")).toBe(false);
    expect(pendingMatterEvents(db)).toEqual([]);
    expect(clearDraftStale(db, "pi_action_proposal", "draft-1")).toBe(true);
    expect(draftStaleness(db, "pi_action_proposal", "draft-1").stale).toBe(false);
  });
});

describe("merging and reading", async () => {
  test("merge moves links and events, keeps both intents, and follows merged_into", async () => {
    const db = await open();
    const keep = createMatter(db, { title: "#1163 noindex", originKind: "issue" });
    const dup = createMatter(db, { title: "#1165 noindex", originKind: "issue" });
    const text = "修复新增三个正式模板页的 noindex 标记";
    addMatterIntent(db, { matterId: keep.id, kind: "original", requester: "owner", rawQuote: "noindex", sourceText: "去掉 noindex" });
    addMatterIntent(db, { matterId: dup.id, kind: "original", requester: "owner", rawQuote: text, sourceText: text });
    linkEntity(db, { matterId: dup.id, entityType: "issue", entityId: 1165, role: "execution" });
    appendMatterEvent(db, { matterId: dup.id, kind: "linked", dedupeKey: "dup-linked" });
    expect(claimRedispatch(db, dup.id)).toBe(true);
    mergeMatters(db, dup.id, keep.id);
    expect(matterForEntity(db, "issue", 1165)).toBe(keep.id);
    const view = readMatterView(db, dup.id)!;
    expect(view.id).toBe(keep.id);
    expect(view.intents.map((intent) => intent.raw_quote)).toEqual(["noindex", text]);
    expect(view.links.map((link) => link.entity_id)).toEqual(["1165"]);
    expect(view.events.map((event) => event.dedupe_key)).toEqual(["dup-linked"]);
    expect(view.redispatch_count).toBe(1);
    expect(listMatters(db).map((matter) => matter.id)).toEqual([keep.id]);
    expect(() => mergeMatters(db, keep.id, dup.id)).toThrow(/itself/);
  });

  test("closed matters drop out of the open list", async () => {
    const db = await open();
    const matter = createMatter(db, { title: "鱼缸灯", originKind: "owner_chat" });
    expect(setMatterStatus(db, matter.id, "done", NOW)).toMatchObject({ status: "done", closed_at: NOW.toISOString() });
    expect(listMatters(db)).toEqual([]);
    expect(listMatters(db, { open: false }).map((item) => item.id)).toEqual([matter.id]);
  });
});
