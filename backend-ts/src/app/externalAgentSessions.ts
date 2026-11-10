/**
 * ADR-XW-0099 2.11: claude / codex sessions the user starts directly on a dev machine.
 *
 * A local hook reports each prompt and each finished turn; the hub keeps the last turns,
 * surfaces a card only when a finished turn went unanswered for a while, and serves a read-only view.
 */
import { posix, win32 } from "node:path";
import { projectLocation } from "../nodes/projectLocation.ts";
import { sessionOwner } from "./sessionContinuationTypes.ts";
import { createHash } from "node:crypto";
import { reconcileContinuationReport } from "./sessionContinuationStore.ts";
import { Type, type Static } from "@sinclair/typebox";
import { Value } from "@sinclair/typebox/value";
import type { RunnerDatabase } from "../db/database.ts";
import { redactSensitiveText } from "../util/redact.ts";
import type { AppAgentSession, AppCard } from "./appContract.ts";
import { agentSessionHeadline, displayTitleLine, agentSessionProject, summarizeAgentReply, agentReplyAsksUser } from "./agentSessionSummary.ts";

/** A finished turn becomes a card only after nobody answered it on the desktop for this long. */
export const UNSEEN_AFTER_MS = 2 * 60_000;
const KEEP_TURNS = 20;
const KEEP_DAYS = 7;
const MAX_PROMPT = 4000;
const MAX_REPLY = 16_000;

const short = (max: number) => Type.String({ maxLength: max });
export const AgentSessionReportSchema = Type.Object({
  agent: Type.Union([Type.Literal("claude"), Type.Literal("codex")]),
  event: Type.Union([Type.Literal("prompt"), Type.Literal("stop"), Type.Literal("end")]),
  session_id: Type.String({ minLength: 1, maxLength: 200, pattern: "^[A-Za-z0-9._:-]+$" }),
  turn_id: Type.Optional(short(200)),
  at: Type.String({ format: "date-time" }),
  machine: Type.Optional(short(120)),
  cwd: Type.Optional(short(1000)),
  branch: Type.Optional(short(200)),
  session_title: Type.Optional(short(500)),
  /** prompt: what the user said; stop: the agent's last reply. Clipped and redacted here before storage. */
  text: Type.Optional(short(200_000))
}, { additionalProperties: false });
export type AgentSessionReport = Static<typeof AgentSessionReportSchema>;

type SessionRow = {
  id: string; device_id: string; agent: "claude" | "codex"; session_id: string; machine: string; cwd: string; branch: string; title: string;
  last_prompt_at: string; last_turn_at: string; seen_at: string; ended_at: string; updated_at: string;
};
type TurnRow = { seq: number; user_text: string; assistant_text: string; prompted_at: string; finished_at: string };

const clip = (value: string, max: number) => value.length > max ? `${value.slice(0, max)}…` : value;
const clean = (value: string | undefined, max: number) => clip(redactSensitiveText((value ?? "").trim()), max);
function projectRoots(db: RunnerDatabase) {
  return db.sqlite.query<{ name: string; cwd: string }, []>("select name,cwd from projects").all()
    .map(row => ({ ...projectLocation(row.cwd), name: row.name }))
    .sort((a, b) => b.path.length - a.path.length);
}

/** 远端绝对路径只在上报节点的项目中匹配，优先选择最深的已登记目录。 */
function project(row: Pick<SessionRow, "device_id" | "cwd">, roots: ReturnType<typeof projectRoots>) {
  const owner = sessionOwner(row.device_id);
  if (owner) {
    const node = owner === "local" ? "" : owner;
    const paths = /^[A-Za-z]:[\\/]|^\\\\/.test(row.cwd) ? win32 : posix;
    const found = roots.find(root => {
      if (root.nodeId !== node || !paths.isAbsolute(root.path) || !paths.isAbsolute(row.cwd)) return false;
      const rel = paths.relative(root.path, row.cwd);
      return !paths.isAbsolute(rel) && rel !== ".." && !rel.startsWith(`..${paths.sep}`);
    });
    if (found) return redactSensitiveText(found.name);
  }
  return agentSessionProject(row.cwd);
}
export const agentSessionCardId = (key: string) => `agent_session:${key}`;

export function validAgentSessionReport(value: unknown): value is AgentSessionReport {
  return Value.Check(AgentSessionReportSchema, value);
}

export function recordAgentSessionReport(db: RunnerDatabase, deviceId: string, report: AgentSessionReport, now = new Date()): void {
  const key = `${report.agent}:${report.session_id}`;
  // Spooled reports keep their own time; a skewed clock must not push a card into the future.
  const at = new Date(Math.min(Date.parse(report.at), now.getTime())).toISOString();
  const receipt = createHash("sha256").update(JSON.stringify([deviceId, report.agent, report.session_id, report.event, report.at, report.turn_id ?? "", report.text ?? "", report.cwd ?? "", report.machine ?? "", report.branch ?? ""])).digest("hex");
  db.transaction(() => {
    if (db.sqlite.query("select 1 from external_agent_report_receipts where id=?").get(receipt)) return;
    db.sqlite.run("insert into external_agent_report_receipts(id,received_at) values(?,?)", [receipt, now.toISOString()]);
    db.sqlite.run("delete from external_agent_report_receipts where received_at<?", [new Date(now.getTime() - 2 * 86_400_000).toISOString()]);
    const existing = db.sqlite.query<SessionRow, [string]>("select * from external_agent_sessions where id=?").get(key);
    if (!existing) {
      db.sqlite.run(`insert into external_agent_sessions(id,agent,session_id,device_id,updated_at) values(?,?,?,?,?)`,
        [key, report.agent, report.session_id, deviceId, at]);
    }
    db.sqlite.run(`update external_agent_sessions set device_id=?,
      machine=coalesce(nullif(?,''),machine), cwd=coalesce(nullif(?,''),cwd), branch=coalesce(nullif(?,''),branch),
      updated_at=max(updated_at,?) where id=?`,
    [deviceId, clip(report.machine ?? "", 120), report.cwd ?? "", report.branch ?? "", at, key]);
    const nativeTitle = displayTitleLine(report.session_title ?? "");
    if (nativeTitle && (!existing || at >= existing.updated_at)) {
      db.sqlite.run("update external_agent_sessions set title=? where id=?", [nativeTitle, key]);
    }
    if (reconcileContinuationReport(db, deviceId, report)) return;
    const last = db.sqlite.query<TurnRow, [string]>("select * from external_agent_turns where session_key=? order by seq desc limit 1").get(key);
    const nextSeq = (last?.seq ?? 0) + 1;
    if (report.event === "prompt") {
      const text = clean(report.text, MAX_PROMPT);
      db.sqlite.run("insert into external_agent_turns(session_key,seq,user_text,prompted_at) values(?,?,?,?)", [key, nextSeq, text, at]);
      db.sqlite.run(`update external_agent_sessions set last_prompt_at=max(last_prompt_at,?), ended_at='',
        title=case when title='' then ? else title end where id=?`, [at, displayTitleLine(text), key]);
    } else if (report.event === "stop") {
      const text = clean(report.text, MAX_REPLY);
      if (last && !last.finished_at) {
        db.sqlite.run("update external_agent_turns set assistant_text=?,finished_at=?,turn_id=? where session_key=? and seq=?",
          [text, at, report.turn_id ?? "", key, last.seq]);
      } else {
        db.sqlite.run("insert into external_agent_turns(session_key,seq,turn_id,assistant_text,finished_at) values(?,?,?,?,?)",
          [key, nextSeq, report.turn_id ?? "", text, at]);
      }
      db.sqlite.run("update external_agent_sessions set last_turn_at=max(last_turn_at,?) where id=?", [at, key]);
    } else {
      db.sqlite.run("update external_agent_sessions set ended_at=? where id=?", [at, key]);
    }
    db.sqlite.run(`delete from external_agent_turns where session_key=? and seq <= (select max(seq) from external_agent_turns where session_key=?) - ?`,
      [key, key, KEEP_TURNS]);
    const cutoff = new Date(now.getTime() - KEEP_DAYS * 86_400_000).toISOString();
    db.sqlite.run("delete from external_agent_turns where session_key in (select id from external_agent_sessions where updated_at < ?)", [cutoff]);
    db.sqlite.run("delete from external_agent_sessions where updated_at < ?", [cutoff]);
    db.sqlite.run("delete from external_agent_messages where session_key not in (select id from external_agent_sessions)");
  }).immediate();
}

function sessionDisplayTitle(db: RunnerDatabase, row: SessionRow): string {
  const title = displayTitleLine(row.title);
  if (title) return title;
  // 老版本可能存下了 IDE 上下文首行，尝试从保留的最早请求恢复。
  const prompts = db.sqlite.query<{ user_text: string }, [string]>(
    "select user_text from external_agent_turns where session_key=? and user_text<>'' order by seq"
  ).all(row.id);
  return prompts.map(turn => displayTitleLine(turn.user_text)).find(Boolean) || `${row.agent} 会话`;
}

/** Finished turns nobody answered on the desktop for {@link UNSEEN_AFTER_MS} and not yet dismissed on the phone. */
export function unseenAgentSessionCards(db: RunnerDatabase, now = new Date()): Array<{ key: string; card: AppCard }> {
  const due = new Date(now.getTime() - UNSEEN_AFTER_MS).toISOString();
  const rows = db.sqlite.query<SessionRow, [string]>(`select * from external_agent_sessions
    where last_turn_at<>'' and last_turn_at<=? and last_turn_at>last_prompt_at and last_turn_at>seen_at`).all(due);
  const roots = rows.length ? projectRoots(db) : [];
  return rows.map(row => {
    const turn = db.sqlite.query<{ assistant_text: string; user_text: string }, [string]>(
      "select assistant_text,user_text from external_agent_turns where session_key=? and finished_at<>'' order by seq desc limit 1"
    ).get(row.id);
    const reply = turn?.assistant_text ?? "";
    const name = project(row, roots);
    const question = agentReplyAsksUser(reply);
    const headline = sessionDisplayTitle(db, row);
    const summary = summarizeAgentReply(reply);
    const body = summary === headline ? "" : summary;
    const card: AppCard = {
      schema: "app.card.v1", id: agentSessionCardId(row.id), kind: question ? "decide" : "delivered", tone: question ? "wait" : "done", label: `${row.agent} · ${question ? "在问你" : "跑完了"}`,
      subject_ref: { type: "agent_session", id: row.id },
      headline,
      ...(body ? { body } : {}),
      ...(name ? { facts: [{ label: "项目", value: name }] } : {}),
      source: [name, row.branch, row.machine].filter(Boolean).join(" · ") || undefined,
      risk: "low", primary_navigation: { label: "看会话", action: "open_session" }, secondary: [{ label: "先不看", decision: "approve" }],
      resume_command: row.agent === "claude" ? `claude --resume ${row.session_id}` : `codex resume ${row.session_id}`,
      updated_at: row.last_turn_at
    };
    return { key: row.id, card };
  });
}

/** 推送只能用这个：用户 prompt 首行（脱敏、约 40 字），不含回复正文。 */
export function agentSessionPromptTitle(db: RunnerDatabase, key: string): string {
  const row = db.sqlite.query<SessionRow, [string]>("select * from external_agent_sessions where id=?").get(key);
  if (!row) return "";
  const prompts = db.sqlite.query<{ user_text: string }, [string]>("select user_text from external_agent_turns where session_key=? and user_text<>'' order by seq desc").all(key);
  return agentSessionHeadline(prompts.map(turn => turn.user_text), "", row.agent, project(row, projectRoots(db)));
}

export function markAgentSessionSeen(db: RunnerDatabase, key: string, now = new Date()): void {
  db.sqlite.run("update external_agent_sessions set seen_at=max(last_turn_at,?) where id=?", [now.toISOString(), key]);
}

export function readAgentSession(db: RunnerDatabase, key: string): AppAgentSession | null {
  const row = db.sqlite.query<SessionRow, [string]>("select * from external_agent_sessions where id=?").get(key);
  if (!row) return null;
  const turns = db.sqlite.query<TurnRow, [string]>("select * from external_agent_turns where session_key=? order by seq").all(key);
  const messages = db.sqlite.query<{ id: string; turn_seq: number }, [string]>("select id,turn_seq from external_agent_messages where session_key=? and turn_seq>0").all(key);
  const messageIds = new Map(messages.map(message => [message.turn_seq, message.id]));
  return {
    contract: "app.agent_session.v1", id: row.id, agent: row.agent, project: project(row, projectRoots(db)), branch: row.branch,
    machine: row.machine, title: sessionDisplayTitle(db, row), open: !row.ended_at,
    last_active_at: [row.last_turn_at, row.last_prompt_at, row.updated_at].filter(Boolean).sort().at(-1)!,
    resume_command: row.agent === "claude" ? `claude --resume ${row.session_id}` : `codex resume ${row.session_id}`,
    turns: turns.map(turn => ({
      seq: turn.seq,
      ...(messageIds.has(turn.seq) ? { message_id: messageIds.get(turn.seq)! } : {}),
      ...(turn.user_text ? { user: turn.user_text } : {}),
      ...(turn.assistant_text ? { assistant: turn.assistant_text } : {}),
      at: turn.finished_at || turn.prompted_at
    }))
  };
}
