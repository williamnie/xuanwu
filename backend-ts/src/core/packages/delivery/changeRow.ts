import { redactSensitiveText } from "../../../util/redact.ts";
import type { Store } from "../../db.ts";
import type { JobState } from "../../package.ts";
import { Refused } from "../../turn.ts";
import type { ChangeAuthor, ChangeBinding, ChangeFacts, ChangeLimit, ChangeTarget, OriginalSessionGuard } from "./changeTypes.ts";
import type { ChangeCheck } from "./changeChecks.ts";
import type { Candidate } from "./changeEvidence.ts";
import type { EffectSource } from "./effectTypes.ts";

/** 改动这一行记着什么，和从上面读出来的几样。 */
export type Phase = "preparing" | "editing" | "capturing" | "checking" | "verifying" | "reviewing" | "ready" | "blocked" | "unknown" | "failed" | "stopped" | "delivered" | "manual";
export interface ChangeRow {
  delivery_id: string; rev: number; version: number; phase: Phase; attempt_id: string; job_id: number;
  request_json: string; candidate_id: string | null; reason: string | null; outcome_json: string | null; updated_at: number;
}
export interface Request {
  source: "chat" | "issue" | "followup"; act: string; limit: ChangeLimit; original: string; task: string; error?: string;
  resume?: ChangeAuthor; askBeforeShip?: boolean;
  retest?: { source: EffectSource; rev: number; action: number };
  takeover?: { fingerprint: string; actionId: number; session: OriginalSessionGuard; owns?: string[] };
  target: ChangeTarget; args: Record<string, unknown>; issue?: { id: number; rev: number };
  from: { todo?: number; byOwner: boolean; turn?: number };
}
export interface Evidence { id: number; command: string; exitCode: number | null; at: number; coversCandidate: boolean }
export interface EditReceipt { ok: boolean; said: string; failure?: JobState["failure"]; agent?: string; thread?: string }
export interface Repair { author: ChangeAuthor; expected: Candidate; reason: string }
export interface Verdict { items: ChangeCheck["items"]; reviewId?: string }
export const requestOf = (row: ChangeRow): Request => JSON.parse(row.request_json) as Request;
export const message = (err: unknown, fallback: string) => err instanceof Refused ? err.message : fallback;
export const note = (text: string) => redactSensitiveText(text).slice(0, 4000);
export const terminal = (state: Phase) => state === "stopped" || state === "failed" || state === "blocked" || state === "delivered" || state === "manual";
export const editKeys = ["project", "machine", "agent", "model", "effort", "speed", "issueId", "issueRev"] as const;

/** 这一次该由谁做：补做、复测、看板重排的都交回原作者。 */
export const authorOf = (request: Request, repair?: Repair): ChangeAuthor | undefined => repair?.author ?? request.retest?.source.author ?? request.resume;
export function bindingOf(row: ChangeRow, before: ChangeFacts, repair?: Repair): ChangeBinding {
  const request = requestOf(row);
  return { deliveryId: row.delivery_id, rev: row.rev, attemptId: row.attempt_id, nodeId: request.target.nodeId, before, limit: request.limit, author: authorOf(request, repair) };
}
/** 改完取证以后，不能往下验的原因。 */
export function heldBack({ request, receipt, before, after, candidate }: { request: Request; receipt: EditReceipt; before: ChangeFacts; after: ChangeFacts; candidate: Candidate }): string | undefined {
  const { limit } = request, owned = request.takeover?.owns;
  if (candidate.outbound === "changed") return "编辑期间远端分支或推送目标已变化，交付先停下";
  if (!receipt.ok) return receipt.failure?.problem || "原执行者说没做成";
  if (candidate.mixed.length) return "和主人原有改动混在一起，不能交付";
  if (owned && candidate.paths.some(path => !owned.includes(path))) return "改动超出已核实的接手范围，先保留现场";
  if (limit === "local") return before.head !== after.head ? "主人说不要提交，但提交号变了" : undefined;
  const loose = after.dirty.some(file => candidate.carried?.includes(file.path) || !before.dirty.some(old => old.path === file.path));
  return candidate.paths.length && (!after.head || after.head === before.head || loose) ? "有改动还没提交，只保留在这台" : undefined;
}
export const letterOf = (text: string, said?: string, checks?: string) => ({
  body: [text, said && `执行器说：${said}`, checks && `验收依据：${checks}`].filter(Boolean).join("\n"),
  note: checks ? "先对照验收依据用 record_delivery_check，模型自报不能给自己验收" : "这是改动阶段的回信，不能当作验收通过或对外操作的许可",
});
/** 摆给主人看的那几行：没完的都在，完了的留最近一百件。 */
export const subjectsOf = (store: Store) => store.all<ChangeRow>(
  `select * from deliveries where kind='change' and (phase not in ('delivered','manual','failed','stopped','blocked')
    or delivery_id in (select delivery_id from deliveries where kind='change' order by updated_at desc limit 100)) order by updated_at desc`).map(row => {
  const input = requestOf(row);
  return { deliveryId: row.delivery_id, rev: row.rev, version: row.version, phase: row.phase, reason: row.reason,
    title: input.original.split("\n", 1)[0], todo: input.from.todo, issue: input.issue?.id,
    jobRef: `J${row.job_id}`, updatedAt: row.updated_at };
});
