#!/usr/bin/env bun
/**
 * 分拣评测（ADR-XW-0103 第 10 节）：用历史里的真实消息，看不同模型会不会判成用户后来实际做的事。
 *
 *   bun scripts/triage-eval.ts pull  --dir <目录>                     # 从 hub 只读拉快照 → snapshot.json
 *   bun scripts/triage-eval.ts sheet --dir <目录> [--runs id,id…]     # 候选消息和之后发生了什么 → sheet.md，供人标注
 *   bun scripts/triage-eval.ts precedents --dir <目录> --model <模型>   # 用快照里的历史归纳先例 → precedents.json
 *   bun scripts/triage-eval.ts run   --dir <目录> --out <名字> --model <模型>[,<模型>…] [--attempts 3] [--case id,id] [--jobs 4] [--precedents]
 *   （pull 可加 --time-zone Asia/Shanghai，要和线上设置的用户时区一致）
 *   bun scripts/triage-eval.ts report --dir <目录> --out <名字>[,<名字>…]
 *
 * - hub 地址和令牌文件只从 XUANWU_HUB_URL、XUANWU_HUB_TOKEN_FILE 读，不打印；全部是 GET。
 * - 标注写在 <目录>/cases.jsonl（格式见 src/pi/evals/triageEvalScore.ts 的 TriageEvalCase）。
 * - claude-* 用本机 claude 命令，其余用 codex 命令，都不带工具、不存会话；推理强度可能和线上不同。
 * - 快照、标注、结果都是真实聊天，<目录> 必须在仓库外（默认 ~/.xuanwu/triage-eval）。
 */
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { openDatabase } from "../src/db/database.ts";
import { cutTriageDatabase, importTriageSnapshot, rebuildTriagePrompt, type TriageSnapshot } from "../src/pi/evals/triageEvalData.ts";
import { scoreTriageOutput, summarizeTriageEval, type TriageEvalCase, type TriageEvalRow } from "../src/pi/evals/triageEvalScore.ts";
import { settleHandlingCases } from "../src/pi/precedents/handlingCaseSettle.ts";
import { assertOutsideRepository } from "../src/pi/inbox/replay/outputGuard.ts";
import { soulTriageSummary } from "../src/pi/soul/soul.ts";
import { triageSystemPrompt } from "../src/pi/inbox/triagePrompt.ts";

type Json = Record<string, any>;
const [command, ...rest] = process.argv.slice(2);
const flag = (name: string, fallback = "") => { const at = rest.indexOf(`--${name}`); return at >= 0 ? rest[at + 1] ?? "" : fallback; };
const list = (value: string) => value.split(",").map((item) => item.trim()).filter(Boolean);
const dir = resolve(flag("dir", join(homedir(), ".xuanwu", "triage-eval")));
assertOutsideRepository(dir, resolve(import.meta.dir, "../.."));
process.umask(0o077);
mkdirSync(dir, { recursive: true });

const snapshot = () => JSON.parse(readFileSync(join(dir, "snapshot.json"), "utf8")) as TriageSnapshot;
const jsonl = <T>(path: string) => readFileSync(path, "utf8").split("\n").filter((line) => line.trim()).map((line) => JSON.parse(line) as T);
const save = (path: string, text: string) => writeFileSync(path, text, { mode: 0o600 });

if (command === "pull") await pull();
else if (command === "sheet") sheet();
else if (command === "precedents") await precedents();
else if (command === "run") await run();
else if (command === "report") report();
else { console.error("用法：triage-eval.ts pull|sheet|run|report（见文件开头）"); process.exit(2); }

async function pull(): Promise<void> {
  const hub = (process.env.XUANWU_HUB_URL ?? "").replace(/\/+$/, "");
  const tokenFile = process.env.XUANWU_HUB_TOKEN_FILE ?? "";
  if (!hub || !tokenFile) { console.error("需要 XUANWU_HUB_URL 和 XUANWU_HUB_TOKEN_FILE"); process.exit(2); }
  const headers = { authorization: `Bearer ${readFileSync(tokenFile, "utf8").trim()}` };
  const get = async (path: string): Promise<any> => {
    const response = await fetch(hub + path, { headers, signal: AbortSignal.timeout(90_000) });
    if (!response.ok) throw new Error(`GET ${path.split("?")[0]} → ${response.status}`);
    return await response.json();
  };
  const chats = await get("/api/pi/inbox/chats") as Json[];
  const messages: TriageSnapshot["messages"] = [];
  await pool(chats, 4, async (chat) => {
    for (let before = ""; ;) {
      const page = await get(`/api/pi/inbox/chats/${chat.id}?limit=200${before}`);
      for (const { attachments, decision, ...message } of page.messages as Json[]) messages.push({ ...message, inbox_chat_id: chat.id });
      if (!page.has_more || !page.next_before) break;
      before = `&before=${page.next_before}`;
    }
  });
  const heads: Json[] = [];
  for (let before = ""; ;) {
    const page = await get(`/api/pi/inbox/triage-runs?limit=100${before}`);
    heads.push(...page.items);
    if (!page.has_more) break;
    before = `&before=${page.next_before}`;
  }
  const runs: TriageSnapshot["runs"] = [];
  const decisions: Json[] = [];
  await pool(heads.filter((head) => head.status === "applied"), 8, async (head) => {
    const detail = await get(`/api/pi/inbox/triage-runs/${head.id}`);
    for (const decision of detail.decisions as Json[]) decisions.push({ ...decision, triage_run_id: head.id, inbox_chat_id: head.chat.id, created_at: head.updated_at });
    const eventIds = (detail.input?.messages as Json[] ?? []).filter((item) => item.to_triage).map((item) => Number(item.event_id));
    if (eventIds.length) runs.push({ id: head.id, chat_id: head.chat.id, created_at: head.created_at, event_ids: eventIds, conclusions: head.conclusions, model: head.model });
  });
  const issues: Json[] = [];
  for (let offset = 0; ; offset += 100) {
    const page = await get(`/api/issues?limit=100&offset=${offset}`) as Json[];
    issues.push(...page.map(({ id, project_id, title, description, status, created_at, updated_at }) => ({ id, project_id, title, description, status, created_at, updated_at })));
    if (page.length < 100) break;
  }
  const displayName = String(messages.find((message) => message.is_self && message.actor)?.actor ?? "");
  const soul = await get("/api/pi/soul").catch(() => ({})) as Json;
  const result: TriageSnapshot = {
    pulled_at: new Date().toISOString(), chats, messages, decisions, issues,
    proposals: await get("/api/pi/action-proposals"),
    projects: ((await get("/api/projects")) as Json[]).map(({ id, name, cwd, sort_order, created_at, updated_at }) => ({ id, name, cwd, sort_order, created_at, updated_at })),
    memories: await get("/api/pi/memory"),
    autonomy_rules: rows(await get("/api/pi/autonomy/rules")),
    skills: (await get("/api/pi/business-skills")).skills,
    rules: (await get("/api/pi/inbox/triage-rules")).compiled,
    self: { displayName, soulSummary: soulTriageSummary(String(soul.content ?? soul.soul?.content ?? "")) },
    time_zone: flag("time-zone") || undefined,
    runs: runs.sort((a, b) => a.id - b.id)
  };
  save(join(dir, "snapshot.json"), JSON.stringify(result));
  console.log(`会话 ${chats.length}，消息 ${messages.length}，分拣 ${runs.length}，结论 ${decisions.length}，提案 ${result.proposals.length}，记忆 ${result.memories.length}，任务 ${issues.length}`);
}

/** 一次分拣一节：当时的消息、玄武的结论、之后 3 小时的对话、随后建的任务。只给人看，不进模型。 */
function sheet(): void {
  const data = snapshot();
  const wanted = new Set(list(flag("runs")).map(Number));
  const picked = data.runs.filter((item) => wanted.size ? wanted.has(item.id) : item.conclusions.some((kind) => !["ignore", "remember"].includes(kind)));
  const label = new Map(data.chats.map((chat) => [chat.id, String(chat.label)]));
  const proposals = new Map(data.proposals.map((proposal) => [String(proposal.id), proposal as Json]));
  const text = picked.map((item) => {
    const all = data.messages.filter((message) => message.inbox_chat_id === item.chat_id).sort((a, b) => Number(a.id) - Number(b.id));
    const first = Math.min(...item.event_ids), last = Math.max(...item.event_ids), end = Date.parse(item.created_at) + 3 * 3_600_000;
    const line = (message: Json) => `${String(message.occurred_at).slice(5, 16)} ${message.is_self ? "【我】" : message.actor} ${item.event_ids.includes(Number(message.id)) ? `[e${message.id}] ` : ""}${String(message.content).replace(/\s+/g, " ").slice(0, 400)}`;
    const conclusions = data.decisions.filter((decision) => decision.triage_run_id === item.id).map((decision) => {
      const proposal = proposals.get(String(decision.proposal_id));
      const action = proposal?.actions?.[0] as Json | undefined;
      return `- ${decision.conclusion} ${JSON.stringify(decision.event_ids)} ${decision.purpose || decision.reason}${proposal ? ` ⇒ ${proposal.status}/${proposal.decision_reason}${action?.payload?.title ? `「${action.payload.title}」` : ""}` : ""}`;
    });
    const issues = data.issues.filter((issue) => Date.parse(String(issue.created_at)) >= Date.parse(item.created_at) && Date.parse(String(issue.created_at)) <= end)
      .map((issue) => `- #${issue.id} ${issue.status} ${issue.title}`);
    return [`## run ${item.id} · ${label.get(item.chat_id)} · ${item.created_at}`,
      ...all.filter((message) => Number(message.id) < first).slice(-4).map((message) => `  ${line(message)}`),
      ...all.filter((message) => Number(message.id) >= first && Number(message.id) <= last).map(line),
      "玄武当时：", ...conclusions, "之后 3 小时：",
      ...all.filter((message) => Number(message.id) > last && Date.parse(String(message.occurred_at)) <= end).slice(0, 12).map((message) => `  ${line(message)}`),
      "同期新建的任务：", ...issues].join("\n");
  }).join("\n\n");
  save(join(dir, "sheet.md"), text + "\n");
  console.log(`${picked.length} 次分拣 → ${join(dir, "sheet.md")}`);
}

/** 只归纳程序拿得准类型的消息（目前是交付分支 / 提交），和分拣里用到的范围一致。 */
async function precedents(): Promise<void> {
  const data = snapshot();
  const model = flag("model");
  const root = mkdtempSync(join(tmpdir(), "triage-eval-"));
  try {
    const db = await openDatabase({ stateDir: join(root, "base") });
    importTriageSnapshot(db, data);
    const now = new Date(Date.parse(data.pulled_at) + 4 * 86_400_000);
    for (;;) {
      const result = await settleHandlingCases(db, async (request) => {
        const output = await callModel(model, `${request.systemPrompt}\n\n---\n\n${request.userPrompt}`);
        if (output === null) throw new Error("model call failed");
        return { output };
      }, { now, max: 1000, onlyQuickKinds: true });
      console.log(JSON.stringify(result));
      if (result.settled + result.unknown === 0) break;
    }
    const all = db.sqlite.query<Json, []>("select * from handling_cases where state='settled'").all().map((row) => ({
      ...row, settled_at: (JSON.parse(row.evidence_refs_json) as Array<{ at: string }>).map((item) => item.at).sort().at(-1) ?? row.settled_at
    }));
    db.close();
    save(join(dir, "precedents.json"), JSON.stringify(all));
    console.log(`先例 ${all.length} 条`);
  } finally { rmSync(root, { recursive: true, force: true }); }
}

async function run(): Promise<void> {
  const data = snapshot();
  const usePrecedents = rest.includes("--precedents");
  if (usePrecedents) data.precedents = JSON.parse(readFileSync(join(dir, "precedents.json"), "utf8"));
  const only = new Set(list(flag("case")));
  const cases = jsonl<TriageEvalCase>(join(dir, "cases.jsonl")).filter((item) => only.size === 0 || only.has(item.id));
  const out = join(dir, "runs", flag("out") || new Date().toISOString().slice(0, 16).replace(/[:T]/g, "-"));
  mkdirSync(join(out, "prompts"), { recursive: true });
  const prompts = await buildPrompts(data, cases, usePrecedents);
  for (const [id, prompt] of prompts) save(join(out, "prompts", `${id}.txt`), prompt);
  const attempts = Math.max(1, Number(flag("attempts", "3")));
  for (const model of list(flag("model"))) {
    const rowsOut: TriageEvalRow[] = [];
    const failures: string[] = [];
    const work = cases.flatMap((item) => Array.from({ length: attempts }, (_, index) => ({ item, attempt: index + 1 })));
    await pool(work, Math.max(1, Number(flag("jobs", "4"))), async ({ item, attempt }) => {
      const raw = await callModel(model, prompts.get(item.id)!);
      // 超时、断线不是模型判错：不计入结果，单独列出。
      if (raw === null) { failures.push(`${item.id}#${attempt}`); return; }
      rowsOut.push({ case_id: item.id, negative: item.negative === true, attempt, raw, verdict: scoreTriageOutput(item, raw) });
    });
    rowsOut.sort((a, b) => a.case_id.localeCompare(b.case_id) || a.attempt - b.attempt);
    save(join(out, `${model.replace(/[^\w.-]/g, "_")}.json`), JSON.stringify({ model, attempts, failures, summary: summarizeTriageEval(rowsOut), rows: rowsOut }, null, 1));
    console.log(model, JSON.stringify(summarizeTriageEval(rowsOut)), failures.length ? `没跑成 ${failures.length} 次` : "");
  }
  report();
}

async function buildPrompts(data: TriageSnapshot, cases: TriageEvalCase[], showPrecedents: boolean): Promise<Map<string, string>> {
  const root = mkdtempSync(join(tmpdir(), "triage-eval-"));
  try {
    const base = await openDatabase({ stateDir: join(root, "base") });
    importTriageSnapshot(base, data);
    base.sqlite.run("pragma wal_checkpoint(truncate)");
    const basePath = base.path;
    base.close();
    const prompts = new Map<string, string>();
    for (const item of cases) {
      const target = data.runs.find((candidate) => candidate.id === item.run_id);
      if (!target) throw new Error(`用例 ${item.id}：快照里没有分拣 ${item.run_id}`);
      if (item.event_ids.some((id) => !target.event_ids.includes(id))) throw new Error(`用例 ${item.id}：消息不在分拣 ${item.run_id} 里`);
      const path = join(root, "case.db");
      copyFileSync(basePath, path);
      const db = await openDatabase({ dbPath: path });
      try {
        db.sqlite.run("pragma foreign_keys = off");
        cutTriageDatabase(db, target.created_at, Math.max(...target.event_ids));
        prompts.set(item.id, `${triageSystemPrompt()}\n\n---\n\n${rebuildTriagePrompt(db, data, target, { showPrecedents })}\n`);
      } finally { db.close(); }
      for (const suffix of ["", "-wal", "-shm"]) rmSync(path + suffix, { force: true });
    }
    return prompts;
  } finally { rmSync(root, { recursive: true, force: true }); }
}

async function callModel(model: string, prompt: string): Promise<string | null> {
  const cwd = mkdtempSync(join(tmpdir(), "triage-eval-call-"));
  const answer = join(cwd, "answer.txt");
  const args = model.startsWith("claude")
    ? ["claude", "-p", "--model", model, "--no-session-persistence", "--tools", "", "--setting-sources", ""]
    : ["codex", "exec", "--ephemeral", "--ignore-user-config", "--ignore-rules", "--skip-git-repo-check", "-s", "read-only", "-m", model,
      "-c", `model_reasoning_effort="${flag("effort", "medium")}"`, "-o", answer, "-"];
  try {
    const child = Bun.spawn(args, { cwd, stdin: new Blob([prompt]), stdout: "pipe", stderr: "ignore" });
    const timer = setTimeout(() => child.kill(), 240_000);
    const stdout = await new Response(child.stdout).text();
    const code = await child.exited;
    clearTimeout(timer);
    if (code !== 0) return null;
    return model.startsWith("claude") ? stdout : existsSync(answer) ? readFileSync(answer, "utf8") : null;
  } finally { rmSync(cwd, { recursive: true, force: true }); }
}

/** 用当前的标注重新判分，不重跑模型。 */
function report(): void {
  const names = list(flag("out"));
  const cases = new Map(jsonl<TriageEvalCase>(join(dir, "cases.jsonl")).map((item) => [item.id, item]));
  for (const name of names) {
    const out = join(dir, "runs", name);
    const results = [...new Bun.Glob("*.json").scanSync(out)].sort().map((file) => {
      const result = JSON.parse(readFileSync(join(out, file), "utf8")) as Json;
      const rescored = (result.rows as TriageEvalRow[]).flatMap((row) => {
        const item = cases.get(row.case_id);
        return item ? [{ ...row, negative: item.negative === true, verdict: scoreTriageOutput(item, row.raw) }] : [];
      });
      return { ...result, rows: rescored, summary: summarizeTriageEval(rescored) };
    });
    const lines = [`# ${name}`, "", "| 模型 | 做法判对 | 反例误动手 | 几次一致 | 输出无效 | 没跑成 |", "| --- | --- | --- | --- | --- | --- |",
      ...results.map((item) => `| ${item.model} | ${percent(item.summary.correct)} | ${percent(item.summary.false_act)} | ${percent(item.summary.stable)} | ${item.summary.invalid} | ${item.failures.length} |`)];
    for (const item of results) {
      lines.push("", `## ${item.model} 判错的`);
      for (const row of (item.rows as TriageEvalRow[]).filter((candidate) => !candidate.verdict.ok)) {
        lines.push(`- ${row.case_id}#${row.attempt} ${row.verdict.problem}｜${row.verdict.summary}｜正确：${cases.get(row.case_id)?.why ?? ""}`);
      }
    }
    save(join(out, "report.md"), lines.join("\n") + "\n");
    console.log(lines.slice(0, 4 + results.length).join("\n"));
  }
}

async function pool<T>(items: T[], size: number, work: (item: T) => Promise<void>): Promise<void> {
  const queue = [...items];
  await Promise.all(Array.from({ length: Math.min(size, queue.length) }, async () => {
    for (let item = queue.shift(); item !== undefined; item = queue.shift()) await work(item);
  }));
}

function rows(value: Json | Json[]): Json[] { return Array.isArray(value) ? value : Object.values(value).find(Array.isArray) as Json[] ?? []; }
function percent(value: number): string { return `${Math.round(value * 1000) / 10}%`; }
