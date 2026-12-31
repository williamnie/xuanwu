import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { APP_CONTRACT_EXPORT_PATH, renderAppContract } from "../../scripts/export-app-contract.ts";
import { appMeta, checkAppContract } from "./appContract.ts";

const fixture = (name: string): unknown =>
  JSON.parse(readFileSync(fileURLToPath(new URL(`../../../mobile/contract/fixtures/${name}`, import.meta.url)), "utf8"));

describe("app.v1 contract", () => {
  test("exported JSON Schema for the mobile app is up to date", () => {
    expect(readFileSync(APP_CONTRACT_EXPORT_PATH, "utf8")).toBe(renderAppContract());
  });

  test("shared fixtures satisfy the contract", () => {
    expect(checkAppContract("app.owner_todos.v1", fixture("owner_todos.json"))).toEqual([]);
    const review = fixture("subject_review_flow.json") as Record<string, unknown>;
    expect(checkAppContract("app.close_unreceived.v1", review.closeUnreceived)).toEqual([]);
    expect(checkAppContract("app.subject_rejected.v1", review.rejectedReceipt)).toEqual([]);
    expect(checkAppContract("app.subject_commits.v1", review.commits)).toEqual([]);
    expect(checkAppContract("app.subject_review.v1", review.request)).toEqual([]);
    expect(checkAppContract("app.subject_detail.v1", review.detail)).toEqual([]);
    expect(checkAppContract("app.card.v1", review.card)).toEqual([]);
    expect(checkAppContract("app.subject_receipt.v1", review.receipt)).toEqual([]);
    expect(checkAppContract("app.subject_receipt.v1", review.takeoverReceipt)).toEqual([]);
    expect(checkAppContract("app.subject_receipt.v1", review.watchReceipt)).toEqual([]);
    expect(checkAppContract("app.status.v1", review.status)).toEqual([]);
    expect(checkAppContract("app.push_test.v1", fixture("push_test.json"))).toEqual([]);
    expect(checkAppContract("app.push_health.v1", fixture("push_health.json"))).toEqual([]);
    for (const value of fixture("push_requests.json") as Record<string, unknown>[]) expect(checkAppContract("token" in value ? "app.push_token.v1" : "app.presence.v1", value)).toEqual([]);
    expect(checkAppContract("app.feed_page.v1", fixture("feed_page.json"))).toEqual([]);
    expect(checkAppContract("app.feed_page.v1", fixture("brief_page.json"))).toEqual([]);
    const brief = (fixture("brief_page.json") as {items: unknown[]}).items[0];
    expect(checkAppContract("app.stream_event.v1", {type: "feed.upsert", item: brief})).toEqual([]);
    expect(checkAppContract("app.feed_page.v1", fixture("delivered_group_page.json"))).toEqual([]);
    expect(checkAppContract("app.hide_delivery.v1", fixture("hide_delivery.json"))).toEqual([]);
    for (const card of fixture("review_cards.json") as unknown[]) expect(checkAppContract("app.card.v1", card)).toEqual([]);
    expect(checkAppContract("app.card.v1", fixture("self_start_card.json"))).toEqual([]);
    expect(checkAppContract("app.card.v1", fixture("countdown_card.json"))).toEqual([]);
    expect(checkAppContract("app.card.v1", fixture("rule_suggestion_card.json"))).toEqual([]);
    expect(checkAppContract("app.say.v1", fixture("say_about_card.json"))).toEqual([]);
    expect(checkAppContract("app.feed_item.v1", fixture("message_about_card.json"))).toEqual([]);
    const attached = fixture("message_attachments.json") as { say: unknown; upload: unknown; message: unknown };
    expect(checkAppContract("app.say.v1", attached.say)).toEqual([]);
    expect(checkAppContract("app.upload.v1", attached.upload)).toEqual([]);
    expect(checkAppContract("app.feed_item.v1", attached.message)).toEqual([]);
    expect(checkAppContract("app.feed_item.v1", fixture("message_tools.json"))).toEqual([]);
    expect(checkAppContract("app.card.v1", fixture("skill_candidate_card.json"))).toEqual([]);
    expect(checkAppContract("app.card.v1", fixture("approval_card.json"))).toEqual([]);
    expect(checkAppContract("app.settings.v1", fixture("app_settings.json"))).toEqual([]);
    expect(checkAppContract("app.todo_list.v1", fixture("todo_list.json"))).toEqual([]);
    expect(checkAppContract("app.agent_list.v1", fixture("agent_list.json"))).toEqual([]);
    expect(checkAppContract("app.card_shown.v1", fixture("card_shown.json"))).toEqual([]);
    for (const name of ["issue_list", "issue_detail", "issue_move"]) expect(checkAppContract(`app.${name}.v1`, fixture(`${name}.json`))).toEqual([]);
    expect(checkAppContract("app.card.v1", fixture("agent_session_card.json"))).toEqual([]);
    expect(checkAppContract("app.card.v1", fixture("agent_session_question_card.json"))).toEqual([]);
    expect(checkAppContract("app.agent_session.v1", fixture("agent_session.json"))).toEqual([]);
    expect(checkAppContract("app.run_timeline.v1", fixture("run_timeline.json"))).toEqual([]);
    for(const event of fixture("run_events.json") as unknown[])expect(checkAppContract("app.run_event.v1",event)).toEqual([]);
    const events = fixture("stream_events.json") as unknown[];
    expect(events.length).toBeGreaterThan(0);
    for (const event of events) expect(checkAppContract("app.stream_event.v1", event)).toEqual([]);
  });

  test("rejects cards with fields outside the contract", () => {
    const page = fixture("feed_page.json") as { items: Array<{ card?: Record<string, unknown> }> };
    const card = { ...page.items[1]?.card, auto_reply_enabled: true };
    expect(checkAppContract("app.card.v1", card)).not.toEqual([]);
  });

  test("navigation primary is additive and never enters decision requests", () => {
    const card=fixture("agent_session_card.json") as Record<string,unknown>;
    expect(checkAppContract("app.card.v1",{...card,primary_navigation:{label:"看会话",action:"open_session",decision:"approve"}})).not.toEqual([]);
    expect(checkAppContract("app.card.v1",{...card,primary_navigation:{label:"看会话",action:"unknown"}})).not.toEqual([]);
    expect(checkAppContract("app.card_decision.v1",{decision:"open_session",expected_updated_at:card.updated_at})).not.toEqual([]);
  });

  test("meta advertises the contract it speaks", () => {
    const meta = appMeta(new Date("2026-11-06T00:00:00Z"));
    expect(meta).toEqual({ contract: "app.v1", supported_contracts: ["app.v1"], server_time: "2026-11-06T00:00:00.000Z" });
    expect(checkAppContract("app.meta.v1", meta)).toEqual([]);
    expect(appMeta(new Date("2026-11-06T00:00:00Z"), "玄武").assistant_name).toBe("玄武");
  });
});
