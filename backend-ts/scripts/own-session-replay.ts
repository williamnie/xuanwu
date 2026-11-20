#!/usr/bin/env bun
/**
 * ADR-XW-0102 验收回放：在 hub 主库的副本上，看"你自己的会话"接进分拣后会怎么判。
 *
 *   bun scripts/own-session-replay.ts --state-dir ~/.xuanwu --out /tmp/own-session-replay \
 *     --chat 赵艺博 --chat 王琳 --since 2026-11-19T16:00:00Z [--summaries-max 80]
 *
 * 1. 只读打开主库，取一致快照写到 <out>/state（之后只写副本）；
 * 2. 在副本上补齐最近 7 天的会话总结（真实模型），打印每条 headline；
 * 3. 把每个 --chat 会话里 --since 之后的他人消息改回待分拣，删掉这段时间的旧结论和它们的提案 / 卡片；
 * 4. 用真实分拣模型重跑，打印结论、关联会话和卡片上那句话，以及整理总结时出的"做过了"卡。
 *
 * 不发消息、不动主库。输出含私人消息：<out> 必须在仓库外。
 */
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { buildRunnerPaths } from "../src/config/paths.ts";
import { openDatabase, type RunnerDatabase } from "../src/db/database.ts";
import { getInboxChat } from "../src/db/repositories/inbox/inboxChats.ts";
import { createBrainModel } from "../src/pi/brain/brainModel.ts";
import { buildTriageJob } from "../src/pi/inbox/inboxScheduler.ts";
import { buildTriageContext } from "../src/pi/inbox/triageContext.ts";
import { createPiTriageModel } from "../src/pi/inbox/triageModel.ts";
import { readTriageRules } from "../src/pi/inbox/triageRules.ts";
import { runInboxTriage } from "../src/pi/inbox/triageRunner.ts";
import { assertOutsideRepository } from "../src/pi/inbox/replay/outputGuard.ts";
import { listOwnSessionSummaries } from "../src/pi/ownSessions/ownSessionStore.ts";
import { runOwnSessionSummariesOnce } from "../src/pi/ownSessions/ownSessionSummaries.ts";
import { ownSessionLinkMessage, readOwnSessionLink } from "../src/pi/ownSessions/ownSessionLinkItem.ts";
import { ownSessionDoneMessage, readOwnSessionDone } from "../src/pi/ownSessions/ownSessionDone.ts";

const REPO_ROOT = resolve(import.meta.dir, "../..");
const lines: string[] = [];
const say = (text = "") => { console.log(text); lines.push(text); };

function args(argv: string[]) {
  const map = new Map<string, string[]>();
  for (let index = 0; index < argv.length; index++) {
    const key = argv[index]!;
    if (!key.startsWith("--")) continue;
    map.set(key.slice(2), [...(map.get(key.slice(2)) ?? []), argv[index + 1] ?? ""]);
    index++;
  }
  return map;
}

function need(map: Map<string, string[]>, key: string): string {
  const value = map.get(key)?.[0];
  if (!value) throw new Error(`--${key} is required`);
  return value;
}

/** 把这段时间的旧判断清掉，消息改回待分拣：模拟"新版分拣第一次看到这些消息"。 */
function resetChat(db: RunnerDatabase, chatId: number, since: string): number {
  return db.transaction(() => {
    const decisions = db.sqlite.query<{ id: number; proposal_id: string; attention_item_id: number }, [number, string]>(
      "select id, proposal_id, attention_item_id from inbox_decisions where inbox_chat_id=? and julianday(created_at)>=julianday(?)"
    ).all(chatId, since);
    for (const row of decisions) {
      if (row.proposal_id) db.sqlite.run("delete from pi_action_proposals where id=?", [row.proposal_id]);
      if (row.attention_item_id) db.sqlite.run("delete from attention_inbox_items where id=?", [row.attention_item_id]);
      db.sqlite.run("delete from inbox_decisions where id=?", [row.id]);
    }
    return db.sqlite.run(`update external_events set inbox_status='pending', inbox_decision_id=0
      where inbox_chat_id=? and is_self=0 and julianday(occurred_at)>=julianday(?)`, [chatId, since]).changes;
  }).immediate();
}

async function main() {
  const map = args(process.argv.slice(2));
  const stateDir = resolve(need(map, "state-dir").replace(/^~(?=\/)/, process.env.HOME ?? "~"));
  const out = resolve(need(map, "out"));
  assertOutsideRepository(out, REPO_ROOT);
  const since = need(map, "since");
  const chats = map.get("chat") ?? [];
  const maxSummaries = Number(map.get("summaries-max")?.[0] ?? 80);

  const live = await openDatabase({ readonlyImportPath: buildRunnerPaths({ stateDir }).dbPath });
  const copyState = join(out, "state");
  const copyPath = buildRunnerPaths({ stateDir: copyState }).dbPath;
  mkdirSync(dirname(copyPath), { recursive: true, mode: 0o700 });
  // 只读连接上取一致快照写成副本（VACUUM INTO 在只读连接上也算写）。
  writeFileSync(copyPath, live.sqlite.serialize(), { mode: 0o600 });
  const triageModel = createPiTriageModel(live);
  const summaryModel = createBrainModel(live, "own_session_summary");
  const rules = readTriageRules(dirname(live.path));
  const db = await openDatabase({ stateDir: copyState });
  const now = new Date();
  try {
    say(`# 会话总结回放 ${now.toISOString()}`);
    say("");
    say("## 1. 会话总结（副本上补齐最近 7 天）");
    let total = 0;
    let doneCards = 0;
    while (total < maxSummaries) {
      const result = await runOwnSessionSummariesOnce(db, { now, model: summaryModel, maxSessions: 8 });
      total += result.updated;
      doneCards += result.done_cards;
      if (result.updated === 0) break;
    }
    for (const row of listOwnSessionSummaries(db, { limit: 200 })) {
      say(`- ${row.last_turn_at.slice(0, 16)} ${row.project_id || "（无项目）"} · ${row.headline}（${row.status}）${row.people.length ? ` 提到：${row.people.join("、")}` : ""}`);
    }
    say("");
    say(`## 2. 做过了卡（整理总结时出的，共 ${doneCards} 张）`);
    for (const row of db.sqlite.query<{ id: number }, []>("select id from attention_inbox_items where primary_intent='own_session_done' and status='new'").all()) {
      const message = ownSessionDoneMessage(db, readOwnSessionDone(db, row.id)!.done);
      say(`- ${message.headline}\n  ${message.body.replace(/\n/g, " ")}\n  （${message.session}）`);
    }
    say("");
    say("## 3. 分拣重跑");
    for (const label of chats) {
      const chatRows = db.sqlite.query<{ id: number }, [string]>("select id from inbox_chats where label=?").all(label);
      if (chatRows.length === 0) { say(`### ${label}：找不到这个会话`); continue; }
      for (const { id } of chatRows) {
        const reset = resetChat(db, id, since);
        say(`### ${label}（inbox_chat:${id}，重新分拣 ${reset} 条）`);
        if (reset === 0) continue;
        const lastAt = db.sqlite.query<{ at: string }, [number]>("select max(occurred_at) as at from external_events where inbox_chat_id=?").get(id)!.at;
        const at = new Date(Date.parse(lastAt) + 10 * 60_000);
        for (let round = 0; round < 6; round++) {
          const chat = getInboxChat(db, id)!;
          const job = buildTriageJob(db, chat, at);
          if (job.pendingEventIds.length === 0) break;
          if (round === 0) say(buildTriageContext(db, job, { now: at }).blocks.own_sessions);
          const before = db.sqlite.query<{ n: number }, [number]>("select coalesce(max(id),0) as n from inbox_decisions where inbox_chat_id=?").get(id)!.n;
          const result = await runInboxTriage(db, job, new AbortController().signal, { model: triageModel, now: () => at, rules });
          if (result.status !== "applied") { say(`- 分拣失败：${"error" in result ? result.error : result.status}`); break; }
          const decisions = db.sqlite.query<{ conclusion: string; reason: string; purpose: string; proposal_id: string; attention_item_id: number }, [number, number]>(
            "select conclusion, reason, purpose, proposal_id, attention_item_id from inbox_decisions where inbox_chat_id=? and id>? order by id"
          ).all(id, before);
          for (const decision of decisions) {
            const link = decision.attention_item_id ? readOwnSessionLink(db, decision.attention_item_id) : null;
            if (link) {
              const message = ownSessionLinkMessage(db, link.link);
              say(`- 【关联卡】${message.headline}\n  ${message.body.replace(/\n/g, " ")}\n  （${message.session}；done=${link.link.done}；原结论 ${decision.conclusion}）`);
            } else if (decision.conclusion !== "ignore") {
              say(`- ${decision.conclusion}：${decision.purpose || decision.reason}${decision.proposal_id ? `（提案 ${decision.proposal_id}）` : ""}`);
            }
          }
          const ignored = decisions.filter(item => item.conclusion === "ignore").length;
          if (ignored) say(`- 不用管 ${ignored} 条`);
        }
      }
    }
  } finally {
    db.close();
    live.close();
  }
  writeFileSync(join(out, "report.md"), lines.join("\n") + "\n", { mode: 0o600 });
  console.log(`\nreport: ${join(out, "report.md")}`);
}

await main();
