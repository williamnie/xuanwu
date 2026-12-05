import { describe, expect, test } from "bun:test";
import { useTestDatabase } from "../../testing/harness.ts";
import { collectBriefFacts } from "../briefs/briefFacts.ts";
import { factsAreEmpty } from "../briefs/briefFormat.ts";
import { createMatter, linkEntity } from "./matterStore.ts";
import { deliverMatter } from "./matterTools.ts";

const open = useTestDatabase("matter-brief-");
const NOW = new Date("2026-12-05T11:00:00Z");

describe("brief reads matter results", () => {
  test("results the main pi sent to the brief appear once, replacing the bare #id line", async () => {
    const db = await open();
    db.sqlite.run("insert into projects (id, name, cwd, provider, sort_order, created_at, updated_at) values ('p', 'p', '/tmp/p', 'codex', 1, ?, ?)", [NOW.toISOString(), NOW.toISOString()]);
    for (const id of [1226, 1227]) {
      db.sqlite.run("insert into issues (id, project_id, title, status, created_at, updated_at) values (?, 'p', ?, 'done', ?, ?)",
        [id, `issue ${id}`, new Date(NOW.getTime() - 3_600_000).toISOString(), new Date(NOW.getTime() - 1_800_000).toISOString()]);
    }
    const matter = createMatter(db, { title: "部署 Dev", originKind: "inbox_proposal" });
    linkEntity(db, { matterId: matter.id, entityType: "issue", entityId: 1226, role: "execution" });
    deliverMatter(db, { matterId: matter.id, mode: "brief", text: "孟浩的修改已合并部署到 Dev，桌面和手机都实测正常。", actor: "pi_main", now: new Date(NOW.getTime() - 600_000) });
    deliverMatter(db, { matterId: matter.id, mode: "silent", text: "", actor: "pi_main", now: new Date(NOW.getTime() - 500_000) });
    const facts = collectBriefFacts(db, { kind: "evening", now: NOW, windowStart: new Date(NOW.getTime() - 86_400_000).toISOString() });
    expect(facts.matter_updates).toEqual([{ matter_id: matter.id, text: "孟浩的修改已合并部署到 Dev，桌面和手机都实测正常。", at: expect.any(String) }]);
    expect(facts.engineering.completed.map((item) => item.id)).not.toContain(1226);
    expect(factsAreEmpty(facts)).toBe(false);
  });
});
