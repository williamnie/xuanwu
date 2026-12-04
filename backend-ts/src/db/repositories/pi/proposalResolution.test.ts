import { describe, expect, test } from "bun:test";
import { useTestDatabase } from "../../../testing/harness.ts";
import { ruleCorrections } from "../../../pi/memory/ruleLearnSources.ts";
import { proposalResolutionMigration } from "../../schema/144_proposal_resolution.ts";
import { createActionProposal, getActionProposal, rejectActionProposal } from "./actionProposals.ts";
import { proposalResolution } from "./proposalResolution.ts";

const open = useTestDatabase("proposal-resolution-");
const reject = (decidedBy: string, reason: string, type = "message.reply_draft") =>
  proposalResolution({ status: "rejected", decidedBy, reason, actionTypes: [type] });

describe("proposalResolution (ADR-XW-0103 §4)", () => {
  test("only an explicit judgement from the user is a correction", () => {
    expect(reject("user", "user_ignore")).toBe("corrected");
    expect(reject("user:mobile", "user_todo", "issue.create")).toBe("corrected");
    expect(reject("user", "user_other: 周报不归我管", "issue.create")).toBe("corrected");
    expect(reject("user", "不用回")).toBe("corrected");
  });
  test("handled, replied, discarded and system closes are not", () => {
    expect(reject("user:mobile", "user_handled")).toBe("handled_by_user");
    expect(reject("inbox_self_reply", "user_replied")).toBe("handled_by_user");
    expect(reject("own_session", "本人已在会话里完成", "issue.create")).toBe("handled_by_user");
    expect(reject("user", "user discarded inbox reply draft")).toBe("draft_unused");
    expect(reject("user", "")).toBe("draft_unused");
    expect(reject("user", "", "issue.create")).toBe("");
    expect(reject("user", "user_edited: 换项目", "issue.create")).toBe("edited");
    expect(reject("inbox_autonomy", "rule_deny")).toBe("expired");
    expect(proposalResolution({ status: "proposed", decidedBy: "", reason: "", actionTypes: [] })).toBe("");
    expect(proposalResolution({ status: "approved", decidedBy: "", reason: "", actionTypes: [] })).toBe("approved");
  });
});

test("rejecting stores the resolution, the backfill agrees, and rule learning skips discarded drafts", async () => {
  const db = await open();
  const now = new Date("2026-12-03T08:00:00Z");
  const reasons = { discarded: "user discarded inbox reply draft", handled: "user_handled", wrong: "user_ignore" };
  for (const [id, reason] of Object.entries(reasons)) {
    createActionProposal(db, {
      id, origin: "inbox", skill_run_id: "inbox", source_item_ids: ["inbox_chat:1"], summary: id, confidence: 1,
      actions: [{ id: "a1", type: "message.reply_draft", risk: "high", requires_approval: true, confidence: 1, rationale: "", summary: "", evidence_refs: [], payload: { draft: "好的", inbox_chat_id: 1, external_event_id: 1 } }]
    });
    rejectActionProposal(db, id, "user", reason);
    db.sqlite.run(`insert into pi_brain_events(origin,kind,subject_ref,title,detail_json,created_at)
      values('owner_decision','rejected',?,?,'{}',?)`, [`proposal:${id}`, id, now.toISOString()]);
  }
  const stored = () => Object.keys(reasons).map((id) => getActionProposal(db, id)!.resolution);
  expect(stored()).toEqual(["draft_unused", "handled_by_user", "corrected"]);
  expect(ruleCorrections(db, now).map((item) => item.correction_key)).toEqual(["proposal:wrong"]);

  db.sqlite.run("alter table pi_action_proposals drop column resolution");
  proposalResolutionMigration.apply!(db.sqlite);
  expect(stored()).toEqual(["draft_unused", "handled_by_user", "corrected"]);
});
