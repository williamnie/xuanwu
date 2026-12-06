import { expect, test } from "bun:test";
import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openDatabase } from "../../db/database.ts";
import { useDatabaseCleanup } from "../../testing/harness.ts";
import { addMatterIntent, appendMatterEvent, createMatter } from "../matters/matterStore.ts";
import { collectBriefFacts } from "./briefFacts.ts";
import { createBrief } from "./briefs.ts";
import { formatFacts } from "./briefFormat.ts";

// v0.4.0：简报按事项补三段——你交代的事、等别人没动静的、替你发了。全部为构造数据。
const trackDatabase = useDatabaseCleanup();
const MORNING = new Date("2026-12-07T00:45:00Z");
const fail = async () => { throw new Error("no model"); };

async function db() {
  return openDatabase({ stateDir: join(await mkdtemp(join(tmpdir(), "xuanwu-brief-matters-")), "state") }).then(trackDatabase);
}

test("你交代的事、两天没动静的等别人、自动代发的原文都进简报；已结的、刚更新的不进", async () => {
  const d = await db();
  const asked = createMatter(d, { title: "把鱼缸灯接进玄武", originKind: "owner_chat", status: "in_progress", now: new Date("2026-12-06T10:00:00Z") });
  addMatterIntent(d, { matterId: asked.id, kind: "original", requester: "owner", rawQuote: "帮我把鱼缸灯接进来", sourceText: "帮我把鱼缸灯接进来", sourceRef: "chat_turn:t1" });
  createMatter(d, { title: "已经做完的事", originKind: "owner_chat", status: "done", now: new Date("2026-12-06T10:00:00Z") });
  const promise = createMatter(d, { title: "赵六承诺 12-03 改服务端", originKind: "commitment", status: "waiting_others", now: new Date("2026-12-03T10:00:00Z") });
  createMatter(d, { title: "刚答应的事", originKind: "commitment", status: "waiting_others", now: new Date("2026-12-06T20:00:00Z") });
  appendMatterEvent(d, { matterId: asked.id, kind: "fact_notice_sent", dedupeKey: "fn1", payload: { text: "已部署到生产，版本 v1.2.3", inbox_chat_id: 0 }, now: new Date("2026-12-06T23:00:00Z") });

  const facts = collectBriefFacts(d, { kind: "morning", now: MORNING, windowStart: "2026-12-06T11:00:00.000Z" });
  expect(facts.owner_matters).toEqual([{ matter_id: asked.id, title: "把鱼缸灯接进玄武", status: "in_progress", asked: "帮我把鱼缸灯接进来" }]);
  expect(facts.waiting_on_others?.map((item) => item.matter_id)).toEqual([promise.id]);
  expect(facts.fact_notices).toEqual([{ to: "", text: "已部署到生产，版本 v1.2.3", at: "2026-12-06T23:00:00.000Z" }]);

  const text = formatFacts(facts, { assistantName: "玄武", timeZone: "UTC" });
  expect(text).toContain("- 你交代的：把鱼缸灯接进玄武（在推进）");
  expect(text).toContain("- 还没动静：赵六承诺 12-03 改服务端");
  expect(text).toContain("玄武替你发了：\n- 给 ?：「已部署到生产，版本 v1.2.3」");
});

test("同一件等别人的事 3 天内只提一次；模型正文漏了代发原文就退回事实清单", async () => {
  const d = await db();
  createMatter(d, { title: "赵六承诺改服务端", originKind: "commitment", status: "waiting_others", now: new Date("2026-12-01T10:00:00Z") });
  const first = await createBrief(d, { kind: "morning", now: MORNING, write: fail, deliver: false });
  expect(first.facts.waiting_on_others).toHaveLength(1);
  const second = await createBrief(d, { kind: "evening", now: new Date("2026-12-07T11:15:00Z"), write: fail, deliver: false });
  expect(second.facts.waiting_on_others).toEqual([]);
  const later = collectBriefFacts(d, { kind: "evening", now: new Date("2026-12-10T11:20:00Z") });
  expect(later.waiting_on_others).toHaveLength(1);

  const m = createMatter(d, { title: "部署", originKind: "owner_chat", status: "in_progress", now: MORNING });
  appendMatterEvent(d, { matterId: m.id, kind: "fact_notice_sent", dedupeKey: "fn", payload: { text: "已上线 v2" }, now: new Date("2026-12-10T00:30:00Z") });
  const brief = await createBrief(d, { kind: "morning", now: new Date("2026-12-10T00:46:00Z"), write: async () => "今天没什么事。", deliver: false });
  expect(brief.generated_by).toBe("facts_only");
  expect(brief.body).toContain("「已上线 v2」");
});
