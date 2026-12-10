import type { RunnerDatabase } from "../db/database.ts";
import { getRun, type RunDetail } from "../db/repositories/runs.ts";
import { HttpError } from "../http/errors.ts";
import type { RunID } from "../domain/run/contracts.ts";
import { listPiApprovalRequests, type PiApprovalRequest } from "../db/repositories/pi/approvalRequests.ts";
import type { AppCard } from "./appContract.ts";
import { bt } from "../i18n/text.ts";
const runAccessLastWritten = new WeakMap<RunnerDatabase, Map<string, number>>();
const RUN_ACCESS_THROTTLE_MS = 60_000;

export function rememberAppRun(db: RunnerDatabase, id: string, now = new Date()): void {
  const nowMs = now.getTime();
  let cache = runAccessLastWritten.get(db);
  if (!cache) {
    cache = new Map();
    runAccessLastWritten.set(db, cache);
  }
  const prev = cache.get(id);
  if (prev !== undefined && nowMs - prev < RUN_ACCESS_THROTTLE_MS) return;
  cache.set(id, nowMs);
  if (cache.size > 500) {
    const cutoff = nowMs - RUN_ACCESS_THROTTLE_MS;
    for (const [key, ts] of cache) if (ts < cutoff) cache.delete(key);
  }
  try {
    db.sqlite.run(
      `insert into app_run_access values(?,?) on conflict(run_id) do update set last_seen_at=excluded.last_seen_at
      where last_seen_at < ?`,
      [id, now.toISOString(), new Date(nowMs - RUN_ACCESS_THROTTLE_MS).toISOString()],
    );
  } catch {
    // 只读刷新 feed 期间偶发写锁竞争时，清掉缓存下次补记，不打断读请求。
    cache.delete(id);
  }
}
export function requireAppRun(db: RunnerDatabase, id: string): RunDetail {
  const access = db.sqlite
    .query<{ last_seen_at: string }, [string]>("select last_seen_at from app_run_access where run_id=?")
    .get(id);
  if (!access || Date.parse(access.last_seen_at) < Date.now() - 24 * 3600_000)
    throw new HttpError(404, "run not available in app");
  const run = getRun(db, id as RunID);
  if (!run) throw new HttpError(404, "run not available in app");
  return run;
}
export function runIsActive(run: RunDetail): boolean {
  return ["created", "running"].includes(run.attempts.at(-1)?.status ?? "");
}
const PENDING_APPROVAL = ["pending", "delivered", "resolve_failed"];
const approvalRunID = (id: string) => (id.startsWith("xw:run:") ? id : `xw:run:issue_runs:${id}`) as RunID;
const record = (value: unknown): Record<string, unknown> =>
  value && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : {};
const textOf = (value: unknown): string =>
  typeof value === "string" ? value.trim() : Array.isArray(value) ? value.filter((v) => typeof v === "string").join(" ").trim() : "";
const clip = (value: string, max = 600) => (value.length > max ? `${value.slice(0, max)}…` : value);

/** What the agent wants to do, read from the already-redacted provider payload (Codex params / Claude canUseTool). */
function approvalDetail(a: PiApprovalRequest, agent: string) {
  let raw: Record<string, unknown> = {};
  try { raw = record(JSON.parse(a.raw_payload_json)); } catch { /* redacted payload may be empty */ }
  const params = record(raw.params), item = record(params.item);
  const command = textOf(params.command) || textOf(item.command);
  const path = textOf(params.path) || textOf(item.path) || textOf(params.grantRoot);
  const tool = textOf(params.tool_name);
  const toolInput = textOf(params.tool_input_summary) || (Object.keys(record(params.tool_input_summary)).length ? JSON.stringify(params.tool_input_summary) : "");
  const reason = textOf(params.reason);
  const headline = command || a.request_type === "command" ? bt("b.app.appRunAccess.1", { agent })
    : path || a.request_type === "file" ? bt("b.app.appRunAccess.2", { agent })
    : tool ? bt("b.app.appRunAccess.3", { agent, tool })
    : a.request_type === "permission" ? bt("b.app.appRunAccess.4", { agent })
    : bt("b.app.appRunAccess.5", { agent });
  const body = command || path || toolInput || a.request_summary || a.summary;
  return { headline, body: body ? clip(body) : undefined, reason: reason ? clip(reason, 200) : undefined };
}

/** How long each agent waits for an answer before denying on its own (see each provider's broker); Codex waits forever. */
const APPROVAL_TIMEOUT_MS: Record<string, number> = {
  claude: 5 * 60_000,
  qoder: 5 * 60_000,
  antigravity: 4 * 60_000 + 50_000,
  agy: 4 * 60_000 + 50_000,
  "pi-coding-agent": 4 * 60_000 + 50_000,
};

function approvalExpiresAt(a: PiApprovalRequest, provider: string): string | undefined {
  const timeout = APPROVAL_TIMEOUT_MS[provider];
  const created = Date.parse(a.created_at);
  return timeout && Number.isFinite(created) ? new Date(created + timeout).toISOString() : undefined;
}

/**
 * A coding agent's pending permission request as a decide card (ADR-XW-0099 2.8, 2.10).
 * The same card id is shown in the feed (and pops the approval sheet) and at the top of the run view.
 * `subject_ref.type = "run"` is reserved for these cards. Only this turn can be approved from the phone.
 */
export function providerApprovalCard(a: PiApprovalRequest, run: RunDetail): AppCard {
  const agent = run.provider || a.provider || "agent";
  const detail = approvalDetail(a, agent);
  const expiresAt = approvalExpiresAt(a, a.provider || run.provider || "");
  return {
    schema: "app.card.v1",
    id: `approval:${a.approval_id}`,
    kind: "decide",
    tone: "problem",
    label: bt("b.app.appRunAccess.6"),
    subject_ref: { type: "run", id: run.id },
    headline: detail.headline,
    ...(run.work_title ? { source: run.work_title } : {}),
    ...(detail.body ? { body: detail.body } : {}),
    ...(detail.reason ? { facts: [{ label: bt("b.app.appRunAccess.7"), value: detail.reason }] } : {}),
    risk: "high",
    primary: { label: bt("b.app.appRunAccess.8"), decision: "approve" },
    secondary: [{ label: bt("b.app.appRunAccess.9"), decision: "reject" }],
    run_ref: { run_id: run.id, agent },
    ...(expiresAt ? { expires_at: expiresAt } : {}),
    updated_at: a.updated_at,
  };
}

export function appRunApprovals(db: RunnerDatabase, run: RunDetail): AppCard[] {
  if (!runIsActive(run)) return [];
  return listPiApprovalRequests(db, { issueId: Number(run.work_id.split(":").at(-1)) })
    .filter((a) => PENDING_APPROVAL.includes(a.status) && [run.id, run.legacy.id].includes(a.run_id))
    .map((a) => providerApprovalCard(a, run));
}

/** Every unresolved permission request whose run is still executing; stale rows of dead runs never surface. */
export function pendingProviderApprovals(db: RunnerDatabase): Array<{ approval: PiApprovalRequest; card: AppCard }> {
  const runs = new Map<string, RunDetail | null>();
  return PENDING_APPROVAL.flatMap((status) => listPiApprovalRequests(db, { status }))
    .flatMap((approval) => {
      if (!approval.run_id) return [];
      const key = approvalRunID(approval.run_id);
      if (!runs.has(key)) runs.set(key, getRun(db, key));
      const run = runs.get(key);
      return run && runIsActive(run) ? [{ approval, card: providerApprovalCard(approval, run) }] : [];
    });
}
