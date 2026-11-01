import { expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openDatabase } from "../../database.ts";
import { useDatabaseCleanup } from "../../../testing/harness.ts";
import { setInboxChatTier, upsertInboxChat } from "./inboxChats.ts";
import { createInboxDecision, listInboxDecisions } from "./inboxDecisions.ts";
import { setInboxPersonTier, upsertInboxPerson } from "./inboxPeople.ts";
import { createInboxTriageRun, getInboxTriageRun } from "./inboxTriageRuns.ts";

const trackDatabase = useDatabaseCleanup();

test("inbox repositories: chat upsert refresh, tiers, runs and decisions", async () => {
  const root = await mkdtemp(join(tmpdir(), "xuanwu-bun-inbox-repo-"));
  const db = await openDatabase({ stateDir: join(root, "state") }).then(trackDatabase);
  try {
    const first = upsertInboxChat(db, { source: "demo", chat_key: "c1", label: "Old", reply_target: { to: "a" } });
    const second = upsertInboxChat(db, { source: "demo", chat_key: "c1", label: "", reply_target: null });
    expect(second.id).toBe(first.id);
    expect(second.label).toBe("Old");
    expect(second.reply_target).toEqual({ to: "a" });
    const third = upsertInboxChat(db, { source: "demo", chat_key: "c1", label: "New", reply_target: { to: "b" } });
    expect([third.label, third.reply_target.to, third.state, third.tier_override]).toEqual(["New", "b", "idle", ""]);
    expect(() => setInboxChatTier(db, first.id, "bogus" as never)).toThrow("tier must be one of");

    upsertInboxPerson(db, { source: "demo", person_key: "p1", display_name: "Pat" });
    const person = setInboxPersonTier(db, "demo", "p1", "context_only");
    expect([person.display_name, person.tier_override]).toEqual(["Pat", "context_only"]);

    const run = createInboxTriageRun(db, {
      inbox_chat_id: first.id, first_event_id: 1, last_event_id: 3, trigger: "replay", prompt_version: "inbox.triage.v1"
    });
    expect(getInboxTriageRun(db, run.id)).toMatchObject({ status: "running", trigger: "replay", last_event_id: 3 });
    const decision = createInboxDecision(db, {
      triage_run_id: run.id, inbox_chat_id: first.id, conclusion: "ignore", reason: "chit_chat", event_ids: [1, 2, 3]
    });
    expect([decision.conclusion, decision.status, decision.event_ids]).toEqual(["ignore", "active", [1, 2, 3]]);
    expect(listInboxDecisions(db, first.id)).toHaveLength(1);
    expect(() => createInboxDecision(db, { triage_run_id: run.id, inbox_chat_id: first.id, conclusion: "ignore", event_ids: [] }))
      .toThrow("at least one event");
  } finally { db.close(); await rm(root, { recursive: true, force: true }); }
});
