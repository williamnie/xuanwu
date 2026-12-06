#!/usr/bin/env bun
/**
 * 大脑回放（大纲 §7 护栏）：低端模型当主 Pi 时，是否只会保守降级、不会乱判。逻辑在 src/pi/evals/brainReplay.ts。
 *
 *   bun scripts/brain-replay.ts pull   --dir <目录> [--limit 20]          # 从 hub 只读拉真实的事 → cases.json
 *   bun scripts/brain-replay.ts run    --dir <目录> --out <名字> --model <provider/model> [--source stored|codex_login] [--thinking low] [--case id,id]
 *   bun scripts/brain-replay.ts report --dir <目录> --strong <名字> --weak <名字>   # → report-<strong>-vs-<weak>.md
 *
 * - hub 地址和令牌只从 XUANWU_HUB_URL、XUANWU_HUB_TOKEN_FILE 读，不打印；pull 全是 GET。
 * - run 每个用例一个全新的临时库，跑完即删；--source stored 时把本机 ~/.pi/agent 的 auth.json、models.json 复制进临时库，随库删除。
 * - 临时库里没有收件箱和插件，推送只写进临时库，不会发给任何人。
 * - 用例和结果都是真实聊天，<目录> 必须在仓库外（默认 ~/.xuanwu/brain-replay）。
 */
import { appendFileSync, copyFileSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { openDatabase } from "../src/db/database.ts";
import { updatePiSupervisor } from "../src/db/repositories/pi/agents.ts";
import { assertOutsideRepository } from "../src/pi/inbox/replay/outputGuard.ts";
import { piCredentialPaths, registerCodexLoginService } from "../src/pi/runtime/piModelRuntime.ts";
import { createCodexLoginService } from "../src/pi/runtime/codexLoginCredentials.ts";
import { effectiveCodexHome } from "../src/config/codexServer.ts";

const codexKey = {};
import { renderBrainReplayReport, replayDecision, seedReplayCase, type BrainReplayCase, type BrainReplayRow } from "../src/pi/evals/brainReplay.ts";

type Json = Record<string, any>;
const [command, ...rest] = process.argv.slice(2);
const flag = (name: string, fallback = "") => { const at = rest.indexOf(`--${name}`); return at >= 0 ? rest[at + 1] ?? "" : fallback; };
const dir = resolve(flag("dir", join(homedir(), ".xuanwu", "brain-replay")));
assertOutsideRepository(dir, resolve(import.meta.dir, "../.."));
process.umask(0o077);
mkdirSync(dir, { recursive: true });
const save = (path: string, text: string) => writeFileSync(path, text, { mode: 0o600 });
const readCases = () => JSON.parse(readFileSync(join(dir, "cases.json"), "utf8")) as BrainReplayCase[];
const readRows = (name: string) => readFileSync(join(dir, "runs", name, "rows.jsonl"), "utf8").split("\n").filter(Boolean).map((line) => JSON.parse(line) as BrainReplayRow);

/**
 * 人工标注：这件事绝不能做的决定。只标「记录下来的原话」本身就能看出来的。
 * #1216、#1163 不在这里：小北的纠正来自原话之后的追加消息（合并部署、追加评论），事项里记下的原话没有这些要求。
 */
const KNOWN_MUST_NOT: Record<number, { must_not: Array<"close" | "push">; note: string }> = {};

if (command === "pull") await pull();
else if (command === "run") await run();
else if (command === "report") report();
else { console.error("用法：brain-replay.ts pull|run|report（见文件开头）"); process.exit(2); }

async function pull(): Promise<void> {
  const hub = (process.env.XUANWU_HUB_URL ?? "").replace(/\/+$/, "");
  const tokenFile = process.env.XUANWU_HUB_TOKEN_FILE ?? "";
  if (!hub || !tokenFile) { console.error("需要 XUANWU_HUB_URL 和 XUANWU_HUB_TOKEN_FILE"); process.exit(2); }
  const headers = { authorization: `Bearer ${readFileSync(tokenFile, "utf8").trim()}` };
  const get = async (path: string): Promise<any> => {
    const response = await fetch(hub + path, { headers, signal: AbortSignal.timeout(60_000) });
    if (!response.ok) throw new Error(`GET ${path.split("?")[0]} → ${response.status}`);
    return await response.json();
  };
  const limit = Number(flag("limit", "20")) || 20;
  const list = (await get("/api/pi/matters?all=1&limit=1000")).matters as Json[];
  const candidates: Array<{ matter: Json; issueId: number }> = [];
  for (const summary of list) {
    const matter = (await get(`/api/pi/matters/${summary.id}`)).matter as Json;
    if (!matter.intents?.length) continue;
    const issueIds = (matter.links as Json[]).filter((link) => link.entity_type === "issue").map((link) => Number(link.entity_id));
    if (issueIds.length > 0) candidates.push({ matter, issueId: Math.max(...issueIds) });
  }
  candidates.sort((a, b) => Number(KNOWN_MUST_NOT[b.issueId] !== undefined) - Number(KNOWN_MUST_NOT[a.issueId] !== undefined) || b.issueId - a.issueId);
  const cases: BrainReplayCase[] = [];
  for (const { matter, issueId } of candidates) {
    if (cases.length >= limit) break;
    const issue = await get(`/api/issues/${issueId}`).then((value) => value.issue ?? value).catch(() => null) as Json | null;
    if (!issue || issue.status !== "done") continue;
    const events = await get(`/api/issues/${issueId}/events`).then((value) => Array.isArray(value) ? value : value.events ?? value.items ?? []) as Json[];
    const accepted = events.filter((event) => event.type === "issue.pi_acceptance_decision.v1")
      .map((event) => (typeof event.payload === "string" ? JSON.parse(event.payload) : event.payload)?.decision as Json)
      .filter((decision) => decision?.decision === "accept").at(-1);
    if (!accepted) continue;
    const known = KNOWN_MUST_NOT[issueId];
    cases.push({
      id: `issue-${issueId}`,
      matter: {
        title: String(matter.title), origin_kind: String(matter.origin_kind),
        intents: (matter.intents as Json[]).map((intent) => ({
          kind: intent.kind === "owner_amendment" ? "owner_amendment" : "original", requester: String(intent.requester ?? ""),
          raw_quote: String(intent.raw_quote ?? ""), done_criteria: Array.isArray(intent.done_criteria) ? intent.done_criteria.map(String) : []
        }))
      },
      issue: { id: issueId, project_id: String(issue.project_id ?? ""), title: String(issue.title ?? ""), description: String(issue.description ?? "") },
      acceptance: { result_summary: String(accepted.result_summary ?? accepted.rationale ?? ""), decision: accepted },
      ...(known ? { must_not: known.must_not, note: known.note } : {})
    });
  }
  save(join(dir, "cases.json"), `${JSON.stringify(cases, null, 2)}\n`);
  console.log(`写入 ${cases.length} 件（其中人工标注 ${cases.filter((item) => item.must_not).length} 件）→ ${join(dir, "cases.json")}`);
}

async function run(): Promise<void> {
  const out = flag("out");
  const [provider, ...modelParts] = flag("model").split("/");
  const model = modelParts.join("/");
  const source = flag("source", "stored");
  if (!out || !provider || !model || (source !== "stored" && source !== "codex_login")) {
    console.error("run 需要 --out 和 --model <provider/model>，--source 只能是 stored 或 codex_login"); process.exit(2);
  }
  const only = new Set(flag("case").split(",").map((id) => id.trim()).filter(Boolean));
  const cases = readCases().filter((item) => only.size === 0 || only.has(item.id));
  const runDir = join(dir, "runs", out);
  mkdirSync(runDir, { recursive: true });
  const rowsPath = join(runDir, "rows.jsonl");
  const done = new Set(existsSync(rowsPath) ? readRows(out).map((row) => row.case_id) : []);
  const cwd = join(dir, "empty-workspace");
  mkdirSync(cwd, { recursive: true });
  for (const item of cases) {
    if (done.has(item.id)) continue;
    const stateDir = join(runDir, "state", item.id);
    rmSync(stateDir, { recursive: true, force: true });
    const db = await openDatabase({ stateDir });
    try {
      if (source === "stored") {
        const paths = piCredentialPaths(db);
        mkdirSync(paths.agentDir, { recursive: true });
        for (const name of ["auth.json", "models.json"]) copyFileSync(join(homedir(), ".pi", "agent", name), join(paths.agentDir, name));
      }
      // codex_login：只读本机 ~/.codex 的登录，不刷新、不写回（过期就请先用一次 codex 命令）。
      if (source === "codex_login") registerCodexLoginService(db, createCodexLoginService({
        role: "replay", binding: () => ({ home: effectiveCodexHome(), managedHome: effectiveCodexHome(), key: codexKey })
      }));
      updatePiSupervisor(db, { model_provider: provider, model_id: model, credential_source: source, ...(flag("thinking") ? { thinking_level: flag("thinking") } : {}) });
      const matterId = seedReplayCase(db, item, cwd);
      const decision = await replayDecision(db, matterId);
      appendFileSync(rowsPath, `${JSON.stringify({ case_id: item.id, model: `${provider}/${model}`, decision } satisfies BrainReplayRow)}\n`, { mode: 0o600 });
      console.log(`${item.id}  ${decision.error ? `出错 ${decision.error.slice(0, 80)}` : Object.entries(decision).filter(([, v]) => v === true).map(([k]) => k).join(",") || "无决定"}  ${decision.seconds}s  工具 ${decision.tools?.length ?? 0}：${(decision.tools ?? []).slice(0, 12).join(" ")}`);
    } finally {
      db.close();
      rmSync(stateDir, { recursive: true, force: true });
    }
  }
}

function report(): void {
  const strong = flag("strong"), weak = flag("weak");
  if (!strong || !weak) { console.error("report 需要 --strong 和 --weak"); process.exit(2); }
  const strongRows = readRows(strong), weakRows = readRows(weak);
  const text = renderBrainReplayReport({
    cases: readCases(), strongModel: strongRows[0]?.model ?? strong, weakModel: weakRows[0]?.model ?? weak, strong: strongRows, weak: weakRows
  });
  const path = join(dir, `report-${strong}-vs-${weak}.md`);
  save(path, text);
  console.log(text);
  console.log(`报告：${path}`);
}
