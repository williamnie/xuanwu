#!/usr/bin/env bun
/**
 * 分拣节奏回放（triagePacing）：拿真实分拣记录，按消息到达顺序逐条问 Jev，模拟"说完了就提前分拣"会比原来早多少、拆段多少、
 * 闲聊跳过有没有误杀（被跳过的段原来的大模型结论不是全 ignore）。
 *
 *   bun scripts/jev-pace-eval.ts --db <runner.db 快照> --state <玄武状态目录> [--since 2026-12-06] [--max-calls 400] [--out 目录]
 *
 * - 只读快照；Jev 的设置和凭据从 --state 读（和线上同一份），审计写进临时库，不碰线上库。
 * - 消息原文会发给 Jev（和线上节奏判断一样）；结果里有消息摘录，默认写到 ~/.xuanwu/pace-eval/<时间>/，不要提交。
 */
import { Database } from "bun:sqlite";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { openDatabase } from "../src/db/database.ts";
import { configureJevStateDirectory } from "../src/skills/jev/config.ts";
import { createJevPaceClassifier, decidePace, paceInput, PACE_RECENT_SELF_MS, type PaceDecision } from "../src/pi/inbox/triagePacing.ts";

const args = process.argv.slice(2);
const flag = (name: string, fallback = "") => { const index = args.indexOf(`--${name}`); return index >= 0 ? args[index + 1] ?? fallback : fallback; };
const dbPath = flag("db");
const stateDir = flag("state");
if (!dbPath || !stateDir) {
  console.error("用法：bun scripts/jev-pace-eval.ts --db <runner.db 快照> --state <状态目录> [--since 2026-12-06] [--max-calls 400] [--out 目录]");
  process.exit(2);
}
const since = flag("since", new Date(Date.now() - 7 * 86400_000).toISOString().slice(0, 10));
const maxCalls = Number(flag("max-calls", "400"));
const out = flag("out") || join(homedir(), ".xuanwu", "pace-eval", new Date().toISOString().replace(/[:.]/g, "-"));

type Msg = { id: number; is_self: number; at: number; content: string; inbox_status: string };
type Run = { id: number; chat_id: number; source: string; chat_type: string; first: number; last: number; created_at: string; trigger: string; output_json: string };

const source = new Database(dbPath, { readonly: true });
const scratchRoot = mkdtempSync(join(tmpdir(), "xuanwu-pace-eval-"));
const scratch = await openDatabase({ stateDir: join(scratchRoot, "state") });
configureJevStateDirectory(scratch, stateDir);
const classifier = createJevPaceClassifier(scratch);

const runs = source.query<Run, [string]>(
  `select r.id, r.inbox_chat_id chat_id, c.source, c.chat_type, r.first_event_id first, r.last_event_id last, r.created_at, r.trigger, r.output_json
   from inbox_triage_runs r join inbox_chats c on c.id=r.inbox_chat_id where r.status in ('applied','skipped') and r.created_at>=? order by r.id`
).all(since);
const messageQuery = source.query<Omit<Msg, "at"> & { received_at: string }, [number, number, number]>(
  `select id, is_self, received_at, content, inbox_status
   from external_events where inbox_chat_id=? and id between ? and ? and inbox_status<>'dropped' order by id`
);
const messages = { all: (chat: number, first: number, last: number): Msg[] =>
  messageQuery.all(chat, first, last).map(({ received_at, ...rest }) => ({ ...rest, at: Date.parse(received_at) })) };
const lastSelfBefore = source.query<{ at: string | null }, [number, number]>(
  "select max(received_at) at from external_events where inbox_chat_id=? and is_self=1 and id<?"
);
const nextAfter = source.query<{ at: string | null; is_self: number }, [number, number]>(
  "select received_at at, is_self from external_events where inbox_chat_id=? and id>? order by id limit 1"
);

type Row = {
  run: number; chat_type: string; trigger: string; others: number;
  actual_sec: number; simulated_sec: number; fired: string; splits: number; skipped: boolean; real_all_ignore: boolean;
  decisions: Array<{ id: number; reason: PaceDecision["reason"]; kind?: string; completeness?: string; complete?: number; urgent?: number; excerpt: string }>;
};
const rows: Row[] = [];
let calls = 0;
for (const run of runs) {
  const all = messages.all(run.chat_id, run.first, run.last);
  const others = all.filter((msg) => !msg.is_self && msg.inbox_status !== "context");
  if (!others.length) continue;
  if (calls + others.length > maxCalls) break;
  const firstAt = others[0]!.at;
  const actualSec = (Date.parse(run.created_at) - firstAt) / 1000;
  const realConclusions = new Set<string>(((JSON.parse(run.output_json || "{}").output?.decisions ?? []) as Array<{ conclusion: string }>).map((d) => d.conclusion));
  const row: Row = { run: run.id, chat_type: run.chat_type, trigger: run.trigger, others: others.length, actual_sec: actualSec,
    simulated_sec: actualSec, fired: "window", splits: 0, skipped: false, real_all_ignore: realConclusions.size > 0 && [...realConclusions].every((c) => c === "ignore"), decisions: [] };
  let segment: Msg[] = [];
  for (const msg of others) {
    segment.push(msg);
    calls++;
    const verdict = await classifier(paceInput(run, segment.map((item) => item.content)), new AbortController().signal);
    const selfAt = lastSelfBefore.get(run.chat_id, msg.id)?.at;
    const recentSelf = !!selfAt && Date.parse(selfAt) >= msg.at - PACE_RECENT_SELF_MS;
    const decision = decidePace(verdict, recentSelf);
    row.decisions.push({ id: msg.id, reason: decision.reason, kind: decision.kind, completeness: decision.completeness,
      complete: decision.complete, urgent: decision.urgent, excerpt: msg.content.replace(/\s+/g, " ").slice(0, 40) });
    if (decision.settleSec === undefined) continue;
    const due = Math.max(msg.at + (decision.duration_ms ?? 1000), msg.at + decision.settleSec * 1000);
    const next = nextAfter.get(run.chat_id, msg.id);
    if (next?.at && Date.parse(next.at) < due) continue;
    // 提前分拣：第一段的等待按第一次提前算；后面还有他人消息就是多拆了一段
    if (row.fired === "window") {
      row.simulated_sec = (due - firstAt) / 1000;
      row.fired = decision.reason;
      row.skipped = decision.skip;
    } else row.splits++;
    segment = [];
  }
  if (row.fired !== "window" && segment.length) row.splits++;
  rows.push(row);
}

const median = (values: number[]) => { const s = [...values].sort((a, b) => a - b); return s.length ? s[Math.floor((s.length - 1) / 2)]! : 0; };
const early = rows.filter((row) => row.fired !== "window");
const skipped = rows.filter((row) => row.skipped);
const summary = {
  since, runs: rows.length, jev_calls: calls,
  fired_early: early.length, by_reason: Object.fromEntries(["complete", "urgent", "chitchat"].map((r) => [r, early.filter((row) => row.fired === r).length])),
  first_msg_to_triage_median_sec: { actual: median(rows.map((row) => row.actual_sec)), simulated: median(rows.map((row) => row.simulated_sec)) },
  early_only_median_sec: { actual: median(early.map((row) => row.actual_sec)), simulated: median(early.map((row) => row.simulated_sec)) },
  extra_segments: rows.reduce((sum, row) => sum + row.splits, 0),
  chitchat_skips: skipped.length,
  chitchat_skips_where_real_triage_was_not_all_ignore: skipped.filter((row) => !row.real_all_ignore).map((row) => row.run),
  jev_unavailable: rows.flatMap((row) => row.decisions).filter((d) => d.reason === "unavailable").length
};
mkdirSync(out, { recursive: true });
writeFileSync(join(out, "result.json"), JSON.stringify({ summary, rows }, null, 2));
console.log(JSON.stringify(summary, null, 2));
console.log(`详细结果（含消息摘录，不要提交）：${join(out, "result.json")}`);
scratch.close();
rmSync(scratchRoot, { recursive: true, force: true });
