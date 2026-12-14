import { recordMatterOwnerProgress } from "../pi/matters/matterOwnerProgress.ts";
import { desktopTurns, latestDesktopTurn, insertDesktopTurn, finishDesktopTurn, pruneDesktopTurns } from "./desktopTurnStore.ts";
/**
 * ADR-XW-0099 2.11: claude / codex sessions the user starts directly on a dev machine.
 *
 * A local hook reports each prompt and each finished turn; the hub keeps the last turns,
 * surfaces a card only when a finished turn went unanswered for a while, and serves a read-only view.
 */
import { posix, win32 } from "node:path";
import { projectLocation } from "../nodes/projectLocation.ts";
import { EXTERNAL_AGENTS, sessionOwner, type ExternalAgent } from "./sessionContinuationTypes.ts";
import { createHash } from "node:crypto";
import { reconcileContinuationReport } from "./sessionContinuationStore.ts";
import { Type, type Static } from "@sinclair/typebox";
import { Value } from "@sinclair/typebox/value";
import type { RunnerDatabase } from "../db/database.ts";
import { redactSensitiveText } from "../util/redact.ts";
import type { AppCard } from "./appContract.ts";
import type { AppAgentSession, AppAgentSessionList } from "./appSessionContract.ts";
import { agentSessionHeadline, displayTitleLine, agentSessionProject, summarizeAgentReply, agentReplyAsksUser } from "./agentSessionSummary.ts";

import { sessionNotifyMode, sessionUnseenDelayMs, UNSEEN_AFTER_MS } from "./sessionNotifyMode.ts";
import { bt } from "../i18n/text.ts";
export { UNSEEN_AFTER_MS };
const KEEP_TURNS = 20;
const KEEP_DAYS = 7;
const MAX_PROMPT = 4000;
const MAX_REPLY = 16_000;

const short = (max: number) => Type.String({ maxLength: max });
export const AgentSessionReportSchema = Type.Object({
  agent: Type.Union(EXTERNAL_AGENTS.map(agent => Type.Literal(agent))),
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
  id: string; device_id: string; agent: ExternalAgent; session_id: string; machine: string; cwd: string; branch: string; title: string;
  last_prompt_at: string; last_turn_at: string; seen_at: string; ended_at: string; updated_at: string;
};

export function resumeCommandFor(agent: ExternalAgent, sessionId: string): string {
  switch (agent) {
    case "claude": return `claude --resume ${sessionId}`;
    case "codex": return `codex resume ${sessionId}`;
    case "pi-coding-agent": return `pi --session ${sessionId}`;
    case "antigravity": return `agy --resume ${sessionId}`;
  }
}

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
    const last = latestDesktopTurn(db, key);
    const nextSeq = (last?.seq ?? 0) + 1;
    if (report.event === "prompt") {
      const text = clean(report.text, MAX_PROMPT);
      insertDesktopTurn(db, key, nextSeq, text, at);
      db.sqlite.run(`update external_agent_sessions set last_prompt_at=max(last_prompt_at,?), ended_at='',
        title=case when title='' then ? else title end where id=?`, [at, displayTitleLine(text), key]);
    } else if (report.event === "stop") {
      const text = clean(report.text, MAX_REPLY);
      if (last && !last.finished_at) {
        finishDesktopTurn(db, key, last.seq, text, at, report.turn_id ?? "");
      } else {
        insertDesktopTurn(db, key, nextSeq, "", "", text, at, report.turn_id ?? "");
      }
      db.sqlite.run("update external_agent_sessions set last_turn_at=max(last_turn_at,?) where id=?", [at, key]);
      recordMatterOwnerProgress(db, key, report.turn_id || String(last && !last.finished_at ? last.seq : nextSeq), text, at);
    } else {
      db.sqlite.run("update external_agent_sessions set ended_at=? where id=?", [at, key]);
    }
    const cutoff = new Date(now.getTime() - KEEP_DAYS * 86_400_000).toISOString();
    pruneDesktopTurns(db, key, KEEP_TURNS, cutoff);
    db.sqlite.run("delete from external_agent_sessions where updated_at < ?", [cutoff]);
    db.sqlite.run("delete from external_agent_messages where session_key not in (select id from external_agent_sessions)");
  }).immediate();
}

function sessionDisplayTitle(db: RunnerDatabase, row: SessionRow): string {
  const title = displayTitleLine(row.title);
  if (title) return title;
  // 老版本可能存下了 IDE 上下文首行，尝试从保留的最早请求恢复。
  const prompts = desktopTurns(db, row.id).filter(turn => turn.user_text);
  return prompts.map(turn => displayTitleLine(turn.user_text)).find(Boolean) || bt("b.app.externalAgentSessions.1", { agent: row.agent });
}

/** 会话停在问你、一天都没再动：你已经走开了，不再挂在首页（会话页里照样看得到）。 */
export const SESSION_CARD_MAX_AGE_MS = 24 * 60 * 60_000;

/** Finished turns nobody answered on the desktop for the session-notify delay (default {@link UNSEEN_AFTER_MS}) and not yet dismissed on the phone. */
export function unseenAgentSessionCards(db: RunnerDatabase, now = new Date()): Array<{ key: string; card: AppCard }> {
  const due = new Date(now.getTime() - sessionUnseenDelayMs(sessionNotifyMode(db))).toISOString();
  const oldest = new Date(now.getTime() - SESSION_CARD_MAX_AGE_MS).toISOString();
  const rows = db.sqlite.query<SessionRow, [string, string]>(`select * from external_agent_sessions
    where last_turn_at<>'' and last_turn_at<=? and last_turn_at>=? and last_turn_at>last_prompt_at and last_turn_at>seen_at`).all(due, oldest);
  const roots = rows.length ? projectRoots(db) : [];
  return rows.flatMap(row => {
    const turn = desktopTurns(db, row.id).filter(turn => turn.finished_at).at(-1);
    const reply = turn?.assistant_text ?? "";
    if (isBackgroundSession(db, row, reply)) return [];
    const name = project(row, roots);
    const question = agentReplyAsksUser(reply);
    const headline = sessionDisplayTitle(db, row);
    const summary = summarizeAgentReply(reply);
    const body = summary === headline ? "" : summary;
    const card: AppCard = {
      schema: "app.card.v1", id: agentSessionCardId(row.id), kind: question ? "decide" : "delivered", tone: question ? "wait" : "done", label: `${row.agent} · ${question ? bt("b.app.externalAgentSessions.2") : bt("b.app.externalAgentSessions.3")}`,
      subject_ref: { type: "agent_session", id: row.id },
      headline,
      ...(body ? { body } : {}),
      ...(name ? { facts: [{ key: "project", label: bt("b.app.feedProjection.project"), value: name }] } : {}),
      source: [name, row.branch, row.machine].filter(Boolean).join(" · ") || undefined,
      risk: "low", primary_navigation: { label: bt("b.app.externalAgentSessions.4"), action: "open_session" }, secondary: [{ label: bt("b.app.externalAgentSessions.5"), decision: "approve" }],
      resume_command: resumeCommandFor(row.agent, row.session_id),
      updated_at: row.last_turn_at
    };
    return [{ key: row.id, card }];
  });
}

/**
 * 不是你自己在聊的会话，不出「跑完了 / 在问你」卡：
 * - 玄武派的执行者会话：任务卡已经管它（按 issue_id 认；旧执行者会话的正文常常只有 RUNNER_OUTCOME 标记）；
 * - Codex / Claude 内部的后台调用（安全审查、建议生成等）：回复是一整段 JSON。
 */
function isBackgroundSession(db: RunnerDatabase, row: SessionRow, reply: string): boolean {
  if (db.sqlite.query("select 1 from agent_sessions where provider=? and provider_session_id=? and issue_id>0 limit 1").get(row.agent, row.session_id)) return true;
  const text = reply.trim();
  if (/^RUNNER_OUTCOME:/m.test(text) && text.replace(/^RUNNER_OUTCOME:.*$/m, "").trim() === "") return true;
  if (!/^[[{]/.test(text)) return false;
  try { JSON.parse(text); return true; } catch { return false; }
}

/** 推送只能用这个：用户 prompt 首行（脱敏、约 40 字），不含回复正文。 */
export function agentSessionPromptTitle(db: RunnerDatabase, key: string): string {
  const row = db.sqlite.query<SessionRow, [string]>("select * from external_agent_sessions where id=?").get(key);
  if (!row) return "";
  const prompts = desktopTurns(db, key).filter(turn => turn.user_text).reverse();
  return agentSessionHeadline(prompts.map(turn => turn.user_text), "", row.agent, project(row, projectRoots(db)));
}

export function markAgentSessionSeen(db: RunnerDatabase, key: string, now = new Date()): void {
  db.sqlite.run("update external_agent_sessions set seen_at=max(last_turn_at,?) where id=?", [now.toISOString(), key]);
}

/**
 * 卡片上让人认出是哪个会话：用 Codex / Claude 里看得到的标题（不是玄武的总结），
 * 加项目、分支和会话 id 开头，能拿去 resume 列表里搜。
 */
export function agentSessionLabel(db: RunnerDatabase, key: string): { title: string; line: string } | null {
  const row = db.sqlite.query<SessionRow, [string]>("select * from external_agent_sessions where id=?").get(key);
  if (!row) return null;
  const title = sessionDisplayTitle(db, row);
  const where = [project(row, projectRoots(db)), redactSensitiveText(row.branch)].filter(Boolean).join(" @ ");
  return { title, line: [row.agent, title, where, row.session_id.slice(0, 8)].filter(Boolean).join(" · ") };
}

/**
 * 玄武关联错会话时让人改选的候选：最近活跃、能续聊（有上报设备）的会话，同项目的排前面。
 * projectName 是玄武项目名，与会话 cwd 落在哪个已登记项目里比对。
 */
export function recentAgentSessionOptions(
  db: RunnerDatabase, input: { exclude: string[]; projectName?: string; limit: number }
): Array<{ key: string; title: string; line: string }> {
  const rows = db.sqlite.query<SessionRow, []>(`select * from external_agent_sessions
    order by max(last_turn_at,last_prompt_at,updated_at) desc limit 30`).all()
    .filter(row => !input.exclude.includes(row.id) && sessionOwner(row.device_id));
  if (!rows.length) return [];
  const roots = projectRoots(db);
  const named = rows.map((row, index) => ({ row, index, same: Boolean(input.projectName) && project(row, roots) === input.projectName }));
  named.sort((a, b) => Number(b.same) - Number(a.same) || a.index - b.index);
  return named.slice(0, input.limit).flatMap(({ row }) => {
    const label = agentSessionLabel(db, row.id);
    return label ? [{ key: row.id, ...label }] : [];
  });
}

export function readAgentSession(db: RunnerDatabase, key: string): AppAgentSession | null {
  const row = db.sqlite.query<SessionRow, [string]>("select * from external_agent_sessions where id=?").get(key);
  if (!row) return null;
  const turns = desktopTurns(db, key);
  const messages = db.sqlite.query<{ id: string; turn_seq: number }, [string]>("select id,turn_seq from external_agent_messages where session_key=? and turn_seq>0").all(key);
  const messageIds = new Map(messages.map(message => [message.turn_seq, message.id]));
  return {
    contract: "app.agent_session.v1", id: row.id, agent: row.agent, project: project(row, projectRoots(db)), branch: row.branch,
    machine: row.machine, title: sessionDisplayTitle(db, row), open: !row.ended_at,
    last_active_at: [row.last_turn_at, row.last_prompt_at, row.updated_at].filter(Boolean).sort().at(-1)!,
    resume_command: resumeCommandFor(row.agent, row.session_id),
    turns: turns.map(turn => ({
      seq: turn.seq,
      ...(messageIds.has(turn.seq) ? { message_id: messageIds.get(turn.seq)! } : {}),
      ...(turn.user_text ? { user: turn.user_text } : {}),
      ...(turn.assistant_text ? { assistant: turn.assistant_text } : {}),
      at: turn.finished_at || turn.prompted_at
    }))
  };
}

/** 独立「会话」页列表：按最近活跃时间倒序返回非后台会话，无论是否已在电脑上看过。 */
export function listRecentAgentSessions(db: RunnerDatabase, limit = 50): AppAgentSessionList {
  const rows = db.sqlite.query<SessionRow, [number]>(`select * from external_agent_sessions
    order by max(last_turn_at,last_prompt_at,updated_at) desc limit ?`).all(Math.max(1, Math.min(limit, 100)));
  const roots = rows.length ? projectRoots(db) : [];
  const sessions = rows.flatMap(row => {
    const turn = desktopTurns(db, row.id).filter(t => t.finished_at).at(-1);
    const reply = turn?.assistant_text ?? "";
    if (isBackgroundSession(db, row, reply)) return [];
    const title = sessionDisplayTitle(db, row);
    const summaryText = summarizeAgentReply(reply);
    const summary = summaryText && summaryText !== title ? summaryText : undefined;
    const unanswered = Boolean(row.last_turn_at) && row.last_turn_at > row.last_prompt_at && row.last_turn_at > row.seen_at;
    const asking = unanswered && agentReplyAsksUser(reply);
    const lastActive = [row.last_turn_at, row.last_prompt_at, row.updated_at].filter(Boolean).sort().at(-1)!;
    return [{
      id: row.id,
      agent: row.agent,
      project: project(row, roots),
      branch: row.branch,
      machine: row.machine,
      title,
      ...(summary ? { summary } : {}),
      open: !row.ended_at,
      asking,
      last_active_at: lastActive
    }];
  });
  return { contract: "app.agent_session_list.v1", sessions };
}
