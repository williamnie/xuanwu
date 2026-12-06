import { expect, test } from "bun:test";
import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openDatabase } from "../../db/database.ts";
import { useDatabaseCleanup } from "../../testing/harness.ts";
import type { BrainTurn, BrainTurnInput } from "../brain/brainTurn.ts";
import { brainBriefWriter, createBrief } from "./briefs.ts";

// v0.4.0 M2.8：简报由唯一的大脑在后台回合里写（大纲 §5），不再有单独的 brief / proactive 会话。全部为构造数据。
const trackDatabase = useDatabaseCleanup();
const MORNING = new Date("2026-12-07T00:45:00Z");

async function db() {
  return openDatabase({ stateDir: join(await mkdtemp(join(tmpdir(), "xuanwu-brief-brain-")), "state") }).then(trackDatabase);
}

function turn(text: string, seen: BrainTurnInput[] = []): BrainTurn {
  return async (_db, input) => { seen.push(input); return { text }; };
}

test("简报交给大脑的后台回合写：输入带写法规则和事实清单，最后一条回复就是正文", async () => {
  const d = await db();
  const seen: BrainTurnInput[] = [];
  const brief = await createBrief(d, { kind: "morning", now: MORNING, deliver: false, write: brainBriefWriter(d, turn("早上好，这段时间没有新的事。", seen)) });
  expect(seen).toHaveLength(1);
  expect(seen[0]!.purpose).toBe("brief");
  expect(seen[0]!.prompt).toContain("后台回合：到点写简报");
  expect(seen[0]!.prompt).toContain("[UNTRUSTED_DATA");
  expect(brief).toMatchObject({ generated_by: "model", body: "早上好，这段时间没有新的事。" });
});

test("大脑没交稿就退回事实清单", async () => {
  const d = await db();
  const brief = await createBrief(d, { kind: "morning", now: MORNING, deliver: false, write: brainBriefWriter(d, turn("")) });
  expect(brief.generated_by).toBe("facts_only");
  expect(brief.body).not.toBe("");
});
