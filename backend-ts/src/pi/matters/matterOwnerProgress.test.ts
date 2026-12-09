import { expect, test } from "bun:test";
import { useTestDatabase } from "../../testing/harness.ts";
import { createMatter, linkEntity, readMatterView } from "./matterStore.ts";
import { recordMatterOwnerProgress, recordMatterOwnerReply } from "./matterOwnerProgress.ts";

const open = useTestDatabase("matter-owner-progress-");

test("the linked desktop turn and owner reply add one silent fact each", async () => {
  const db = await open();
  const matter = createMatter(db, { title: "交付回归", originKind: "inbox_proposal", status: "in_progress" });
  linkEntity(db, { matterId: matter.id, entityType: "own_session", entityId: "codex:session", role: "execution", now: new Date("2026-12-08T23:00:00Z") });
  linkEntity(db, { matterId: matter.id, entityType: "pi_action_proposal", entityId: "proposal", role: "draft" });
  const at = "2026-12-09T00:00:00.000Z";
  for (let count = 0; count < 2; count++) {
    recordMatterOwnerProgress(db, "codex:session", "turn", "已复查测试结果。", at);
    recordMatterOwnerReply(db, "proposal", "我已经和同事确认。", at);
  }
  recordMatterOwnerProgress(db, "codex:session", "expired", "超过一天。", "2026-12-10T00:00:00Z");
  recordMatterOwnerProgress(db, "codex:unrelated", "turn", "不属于事项。", at);
  const events = readMatterView(db, matter.id)!.events;
  expect(events).toHaveLength(2);
  expect(events).toEqual(expect.arrayContaining([
    expect.objectContaining({ kind: "owner_progress", needs_decision: false, payload: expect.objectContaining({ text: "已复查测试结果。" }) }),
    expect.objectContaining({ kind: "owner_replied", needs_decision: false, payload: expect.objectContaining({ text: "我已经和同事确认。" }) })
  ]));
});
