import { draftDirectTaskReply } from "./directTaskReply.ts";
import type { RunnerDatabase } from "../../db/database.ts";
import { createActionProposal, getActionProposal } from "../../db/repositories/pi/actionProposals.ts";
import { formatUntrustedContent } from "../../security/promptInjectionDefense.ts";
import { redactSensitiveText } from "../../util/redact.ts";
import { bt } from "../../i18n/text.ts";
import { runBrainBackgroundTurn, type BrainTurn } from "../brain/brainTurn.ts";
import { deliverMatter } from "./matterTools.ts";
import { addMatterIntent, appendMatterEvent, createMatter, getMatter, linkEntity, matterForEntity, settleMatterEvent, setMatterStatus, type MatterEvent } from "./matterStore.ts";

export const DIRECT_TASK_EVENT = "entrusted";
const READ_QUERY = /查(?:一下|下|看|验|询|日志|状态|文档|接口)|核对|确认.{0,10}(?:状态|是否|版本|结果)|看.{0,12}(?:状态|日志|文档|结果|记录)|(?:什么|多少|几个|成功了[吗没]|怎么样)[？?]?$|\b(?:check|look up|read|inspect|status)\b/i;
const CHANGE_REQUEST = /改代码|实现|开发|修复|重构|写代码|部署|发布|上线|合并|提交|发送|删除|执行命令|跑测试|漏洞利用|入侵|破解|\b(?:write|deploy|merge|push|exploit|delete)\b/i;

export function isDirectTaskReadOnly(text: string): boolean {
  const actionable = text.replace(/(?:部署|发布|上线|提交)(?:状态|结果|记录|时间)|是否(?:已|已经)(?:部署|上线|发布)/g, "");
  return READ_QUERY.test(text) && !CHANGE_REQUEST.test(actionable);
}

export function entrustDirectTask(db: RunnerDatabase, input: {
  title: string; source: string; chatId: number; projectId: string; eventIds: number[]; now: Date
}): number {
  const refs = input.eventIds.map((id) => `external_event:${id}`);
  const existing = input.eventIds.map((id) => matterForEntity(db, "external_event", id)).find((id) => id !== null);
  const matter = existing !== undefined && existing !== null ? getMatter(db, existing) : null;
  if (matter?.status === "done" || matter?.status === "dropped") return matter.id;
  const id = matter?.id ?? createMatter(db, { title: input.title, originKind: "direct_task",
    originRef: refs[0], projectId: input.projectId, status: "in_progress", now: input.now }).id;
  const quotes: string[] = [];
  for (const eventId of input.eventIds) {
    const event = db.sqlite.query<{ content: string; sender_key: string }, [number, number]>(
      "select content,sender_key from external_events where id=? and inbox_chat_id=? and is_self=0"
    ).get(eventId, input.chatId);
    const owner = matterForEntity(db, "external_event", eventId);
    if (!event || (owner !== null && owner !== id)) continue;
    const ref = `external_event:${eventId}`;
    if (owner === null) linkEntity(db, { matterId: id, entityType: "external_event", entityId: eventId, role: "context", now: input.now });
    const quote = event.content.trim().slice(0, 700);
    if (!quote) continue;
    quotes.push(redactSensitiveText(quote));
    if (!matter) addMatterIntent(db, { matterId: id, kind: "original", requester: `${input.source}:${event.sender_key}`,
      rawQuote: quote, sourceText: event.content, sourceRef: ref, now: input.now });
  }
  appendMatterEvent(db, { matterId: id, kind: DIRECT_TASK_EVENT, dedupeKey: `direct_task:${refs.join(",")}`, needsDecision: true, now: input.now,
    payload: { created_matter: !matter, project_id: input.projectId, title: input.title, source: input.source, chat_id: input.chatId, evidence_refs: refs, request: quotes.join("\n") } });
  return id;
}

export async function runEntrustedDirectTask(db: RunnerDatabase, event: MatterEvent, now: Date,
  turn: BrainTurn = runBrainBackgroundTurn): Promise<"decided" | "fallback" | null> {
  const matter = getMatter(db, event.matter_id);
  if (!matter || matter.status === "done" || matter.status === "dropped") return settleMatterEvent(db, event.id, "decided", now) ? "decided" : null;
  const request = String(event.payload.request ?? "");
  let summary = "";
  let evidence: string[] = [];
  let completed = false;
  if (request) {
    try {
      const result = await turn(db, { purpose: "direct_task", readOnly: true, readOnlyProjectId: String(event.payload.project_id ?? ""), timeoutMs: 60_000, prompt: [
        "只读核对。不运行命令、不改代码、不发消息、不改变任何外部状态。只输出 JSON {status,summary,evidence_refs}。status 只能是 done 或 needs_issue。summary 先说实际查到的结论，evidence_refs 只写确实查到的来源。无法只读办完就用 needs_issue。",
        formatUntrustedContent({ ref: `matter:${matter.id}`, text: request }, "external_message")
      ].join("\n") });
      const parsed = JSON.parse(result.text.trim().replace(/^\x60\x60\x60(?:json)?\s*|\s*\x60\x60\x60$/gi, "")) as Record<string, unknown>;
      summary = typeof parsed.summary === "string" ? redactSensitiveText(parsed.summary.trim()).slice(0, 700) : "";
      evidence = Array.isArray(parsed.evidence_refs)
        ? parsed.evidence_refs.filter((ref): ref is string => typeof ref === "string" && ref.trim().length > 2
          && (result.toolEvidence ?? []).some((tool) => tool.includes(ref.trim()))).slice(0, 8)
          .map((ref) => redactSensitiveText(ref).slice(0, 180)) : [];
      completed = parsed.status === "done" && Boolean(summary) && evidence.length > 0;
    } catch {
      summary = bt("b.pi.matters.directTask.incomplete");
    }
  }
  return db.transaction(() => {
    const current = db.sqlite.query<{ outcome: string }, [number]>(
      "select decision_outcome outcome from matter_events where id = ?"
    ).get(event.id);
    if (current?.outcome !== "pending") return null;
    if (completed) {
      deliverMatter(db, { matterId: matter.id, mode: "brief", text: `${summary}\n${evidence.join(" · ")}`, actor: "direct_task", now });
      draftDirectTaskReply(db, event, summary, evidence, now);
      if (event.payload.created_matter === true) setMatterStatus(db, matter.id, "done", now);
    } else {
      const proposalId = `direct-task-followup:${event.id}`;
      if (!getActionProposal(db, proposalId)) {
        const refs = Array.isArray(event.payload.evidence_refs) ? event.payload.evidence_refs.filter((ref): ref is string => typeof ref === "string") : [];
        createActionProposal(db, { id: proposalId, origin: "inbox", skill_run_id: `matter:${matter.id}`,
          source_item_ids: [`inbox_chat:${String(event.payload.chat_id ?? "")}`], evidence_refs: refs,
          status: "proposed", summary: matter.title, actions: [{ type: "issue.create", requires_approval: true, risk: "high",
            payload: { source: event.payload.source, source_kind: "inbox", project_id: matter.project_id, status: "triage",
              project_confirmation_required: !matter.project_id, title: matter.title,
              body: [summary, evidence.join(" · "), request.split(/\r?\n/).map((line) => `> ${line}`).join("\n")].filter(Boolean).join("\n\n") } }] });
        linkEntity(db, { matterId: matter.id, entityType: "pi_action_proposal", entityId: proposalId, role: "origin", now });
      }
      setMatterStatus(db, matter.id, "waiting_user", now);
    }
    const outcome = completed ? "decided" : "fallback";
    return settleMatterEvent(db, event.id, outcome, now) ? outcome : null;
  }).immediate();
}
