import { describe, expect, test } from "bun:test";
import { type RunnerDatabase } from "../db/database.ts";
import { listNotifications } from "../db/repositories/notifications.ts";
import { EventBus } from "../events/bus.ts";
import { publishPiNeedsUserNotification } from "./piNotifier.ts";
import { useTestDatabase } from "../testing/harness.ts";
import { insertProject } from "../runner/interruptTestFixtures.ts";

const openFixtureDatabase = useTestDatabase();

describe("PI needs-user notification engine", () => {

  test("dedupes action needs-user notifications by action id", async () => {
    const database = await openFixtureDatabase();
    const bus = new EventBus();
    const events: unknown[] = [];
    const stop = bus.observe((event) => events.push(event));
    try {
      insertProject(database, "demo");
      insertIssue(database, 7, "demo");
      const input = {
        actionID: "needs-user-action",
        bus,
        database,
        diagnosis: "provider_auth_failed",
        issue: { id: 7, project_id: "demo", status: "failed", title: "Needs user" },
        message: "Provider failed TOKEN=secret at /Users/secret/log.ts\n    at leak (/tmp/stack.js:1)",
        nextStep: "Refresh provider credentials and retry.",
        project: { id: "demo", name: "Demo" },
        provider: "codex"
      };

      const first = publishPiNeedsUserNotification({ ...input, now: new Date("2026-01-01T00:00:00Z") });
      const duplicate = publishPiNeedsUserNotification({ ...input, now: new Date("2026-01-01T00:10:00Z") });
      const nextAction = publishPiNeedsUserNotification({
        ...input,
        actionID: "needs-user-action-2",
        now: new Date("2026-01-01T00:11:00Z")
      });
      const text = JSON.stringify({ events, first, rows: listNotifications(database, { unreadOnly: true }) });

      expect(first).toMatchObject({
        action_id: "needs-user-action",
        event: "pi.needs_user",
        issue_id: 7,
        provider: "codex",
        reason: "provider_auth_failed"
      });
      expect(duplicate).toBeNull();
      expect(nextAction).toMatchObject({ action_id: "needs-user-action-2" });
      expect(events).toHaveLength(2);
      expect(listNotifications(database, { unreadOnly: true })).toHaveLength(2);
      expect(text).toContain("Refresh provider credentials");
      expect(text).not.toContain("secret");
      expect(text).not.toContain("/Users/secret");
      expect(text).not.toContain("at leak");
    } finally {
      stop();
    }
  });
});

function insertIssue(db: RunnerDatabase, id: number, projectID: string): void {
  db.sqlite.run(
    `insert into issues (id, project_id, title, status, created_at, updated_at)
     values (?, ?, ?, ?, ?, ?)`,
    [id, projectID, "Needs user", "failed", "2026-01-01T00:00:00Z", "2026-01-01T00:00:00Z"]
  );
}
