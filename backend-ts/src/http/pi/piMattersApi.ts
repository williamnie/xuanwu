/**
 * v0.4.0 M1 T1 + M2.7：Matter 读写接口。
 *
 * | GET  | /api/pi/matters                  | 事项列表（附草稿/过期草稿数与原始意图预览） |
 * | GET  | /api/pi/matters/:id              | 一件事的全貌：意图、实体、草稿正文与 stale 态、关联 issue、事件 |
 * | POST | /api/pi/matters/:id/amend        | 主人追加或修改要求（复用 ownerMatterTools.amendMatter） |
 * | POST | /api/pi/matters/:id/status       | 主人手动结案 / 放弃 / 重开（结案/放弃时 settle pending 事件） |
 * | POST | /api/pi/matters/:id/drafts/void  | 作废挂靠的回复草稿（调用 matterDrafts.voidMatterDraft） |
 */
import type { RunnerDatabase } from "../../db/database.ts";
import { getImReplyDraft } from "../../db/repositories/imReplyOutbox.ts";
import { getInboxChat } from "../../db/repositories/inbox/inboxChats.ts";
import { getIssue } from "../../db/repositories/issues.ts";
import { getActionProposal } from "../../db/repositories/pi/actionProposals.ts";
import type { EventBus } from "../../events/bus.ts";
import { voidMatterDraft, type MatterDraftEntityType } from "../../pi/matters/matterDrafts.ts";
import {
  appendMatterEvent,
  getMatter,
  listMatters,
  MatterError,
  readMatterView,
  resolveMatterId,
  setMatterStatus,
  settleMatterEvent,
  type MatterLink
} from "../../pi/matters/matterStore.ts";
import { amendMatter } from "../../pi/matters/ownerMatterTools.ts";
import { correctFactNotice, FactNoticeNotFound } from "../../pi/matters/factNotice.ts";
import { cleanString } from "../../util/values.ts";
import { HttpError, json } from "../errors.ts";
import type { Router } from "../router.ts";
import { objectBody, requireAutonomyUser } from "./piAutonomyApi.ts";

export type PiMattersRouteContext = { database: RunnerDatabase; bus?: EventBus };

type MatterDraftSummary = {
  entity_type: MatterDraftEntityType;
  entity_id: string;
  status: string;
  content: string;
  target_label: string;
  stale: boolean;
  stale_at: string;
  stale_reason: string;
  sendable: boolean;
  editable: boolean;
};

type MatterIssueSummary = {
  id: number;
  title: string;
  status: string;
  project_id: string;
};

export function registerPiMattersRoutes(router: Router, context: PiMattersRouteContext, prefix = "/api/pi/matters"): void {
  const base = prefix.replace(/\/$/, "");
  router.get(base, (request) => {
    const params = new URL(request.url).searchParams;
    const project = params.get("project");
    const matters = listMatters(context.database, {
      open: params.get("all") !== "1",
      limit: Number(params.get("limit") ?? 100) || 100,
      ...(project !== null ? { projectId: project } : {})
    });
    return json({ matters: enrichMatterList(context.database, matters) });
  });

  router.get(`${base}/:id`, (request) => {
    const id = parseMatterId(request);
    try {
      const view = readMatterView(context.database, id);
      if (!view) throw new HttpError(404, "matter not found");
      return json({
        matter: {
          ...view,
          drafts: hydrateMatterDrafts(context.database, view.links),
          issues: hydrateMatterIssues(context.database, view.links)
        }
      });
    } catch (error) {
      if (error instanceof MatterError) throw new HttpError(404, "matter not found");
      throw error;
    }
  });

  router.post(`${base}/:id/amend`, async (request) => {
    requireAutonomyUser(request);
    const id = parseMatterId(request);
    const body = await objectBody(request);
    const text = cleanString(body.text);
    if (!text) throw new HttpError(400, "amend text is required");
    try {
      const now = new Date();
      const { matter, intent } = amendMatter(context.database, {
        matterId: id,
        words: text,
        quote: text,
        sourceRef: `app:${crypto.randomUUID()}`,
        now
      });
      context.bus?.publish({
        type: "matter.updated",
        payload: JSON.stringify({ matter_id: matter.id, kind: "owner_amended" }),
        created_at: now.toISOString()
      });
      return json({ matter, intent });
    } catch (error) {
      throw mapMatterWriteError(error);
    }
  });

  router.post(`${base}/:id/status`, async (request) => {
    requireAutonomyUser(request);
    const id = parseMatterId(request);
    const body = await objectBody(request);
    const status = cleanString(body.status);
    if (status !== "done" && status !== "dropped" && status !== "open") {
      throw new HttpError(400, "status must be one of done, dropped, open");
    }
    const reason = cleanString(body.reason).slice(0, 300);
    try {
      const resolvedId = resolveMatterId(context.database, id);
      if (!getMatter(context.database, resolvedId)) throw new HttpError(404, "matter not found");
      const now = new Date();
      const updated = context.database.sqlite.transaction(() => {
        appendMatterEvent(context.database, {
          matterId: resolvedId,
          kind: "owner_status",
          needsDecision: false,
          payload: { status, reason },
          dedupeKey: `matter:${resolvedId}:owner_status:${status}:${crypto.randomUUID()}`,
          now
        });
        // 在同一事务内先记下主人重新打开的决定，再解除对后台状态变更的限制。
        const next = setMatterStatus(context.database, resolvedId, status, now);
        if (status === "done" || status === "dropped") {
          const pending = context.database.sqlite.query<{ id: number }, [number]>(
            "select id from matter_events where matter_id = ? and needs_decision = 1 and decision_outcome = 'pending'"
          ).all(resolvedId);
          for (const ev of pending) settleMatterEvent(context.database, ev.id, "decided", now);
        }
        return next;
      })();
      context.bus?.publish({
        type: "matter.updated",
        payload: JSON.stringify({ matter_id: updated.id, kind: "owner_status", status }),
        created_at: now.toISOString()
      });
      return json({ matter: updated });
    } catch (error) {
      throw mapMatterWriteError(error);
    }
  });

  router.post(`${base}/:id/fact-notice/correct`, (request) => factNoticeCorrectionResponse(context, request));
  router.post(`${base}/:id/drafts/void`, async (request) => {
    const actor = requireAutonomyUser(request);
    const id = parseMatterId(request);
    const body = await objectBody(request);
    const entityType = cleanString(body.entity_type);
    const entityId = cleanString(body.entity_id);
    if (entityType !== "pi_action_proposal" && entityType !== "im_reply_draft") {
      throw new HttpError(400, "entity_type must be pi_action_proposal or im_reply_draft");
    }
    if (!entityId) throw new HttpError(400, "entity_id is required");
    const reason = cleanString(body.reason).slice(0, 300) || "owner voided draft";
    try {
      const resolvedId = resolveMatterId(context.database, id);
      const view = readMatterView(context.database, resolvedId, 1);
      if (!view) throw new HttpError(404, "matter not found");
      const owned = view.links.some((l) => l.entity_type === entityType && l.entity_id === entityId);
      if (!owned) throw new HttpError(404, "draft does not belong to this matter");
      const result = voidMatterDraft(context.database, { entityType, draftId: entityId, reason, actor });
      return json({ ok: true, voided: result });
    } catch (error) {
      throw mapMatterWriteError(error);
    }
  });
}

function enrichMatterList(db: RunnerDatabase, matters: ReturnType<typeof listMatters>) {
  if (matters.length === 0) return [];
  const ids = matters.map((m) => m.id);
  const placeholders = ids.map(() => "?").join(",");
  const draftRows = db.sqlite.query<{ matter_id: number; total: number; stale: number }, number[]>(
    `select matter_id,
       count(*) as total,
       sum(case when stale_at <> '' then 1 else 0 end) as stale
     from matter_links
     where matter_id in (${placeholders}) and role = 'draft'
     group by matter_id`
  ).all(...ids);
  const draftByMatter = new Map(draftRows.map((row) => [row.matter_id, row]));

  const staleLinks = db.sqlite.query<{ matter_id: number; entity_id: string }, number[]>(
    `select matter_id, entity_id
     from matter_links
     where matter_id in (${placeholders})
       and role = 'draft'
       and stale_at <> ''
       and entity_type = 'pi_action_proposal'`
  ).all(...ids);
  const staleProposalIdsByMatter = new Map<number, string[]>();
  for (const row of staleLinks) {
    const list = staleProposalIdsByMatter.get(row.matter_id) ?? [];
    list.push(row.entity_id);
    staleProposalIdsByMatter.set(row.matter_id, list);
  }

  const intentRows = db.sqlite.query<{ matter_id: number; raw_quote: string }, number[]>(
    `select i.matter_id, i.raw_quote
     from matter_intents i
     where i.matter_id in (${placeholders})
       and i.id = (select min(id) from matter_intents where matter_id = i.matter_id)`
  ).all(...ids);
  const intentByMatter = new Map(intentRows.map((row) => [row.matter_id, row.raw_quote]));

  return matters.map((matter) => {
    const counts = draftByMatter.get(matter.id);
    const raw = (intentByMatter.get(matter.id) ?? "").replace(/\s+/g, " ").trim();
    return {
      ...matter,
      draft_count: counts?.total ?? 0,
      stale_draft_count: counts?.stale ?? 0,
      stale_proposal_ids: staleProposalIdsByMatter.get(matter.id) ?? [],
      intent_preview: raw.length > 140 ? `${raw.slice(0, 140)}…` : raw
    };
  });
}

function hydrateMatterDrafts(db: RunnerDatabase, links: MatterLink[]): MatterDraftSummary[] {
  const out: MatterDraftSummary[] = [];
  for (const link of links) {
    if (link.entity_type === "pi_action_proposal") {
      const proposal = getActionProposal(db, link.entity_id);
      if (!proposal) continue;
      const action = proposal.actions[0];
      const isReply = proposal.actions.length === 1 && (action?.type === "message.reply_draft" || action?.type === "message.reply_send");
      if (!isReply && link.role !== "draft") continue;
      const chatId = Number(action?.payload?.inbox_chat_id ?? 0);
      const chat = chatId > 0 ? getInboxChat(db, chatId) : null;
      const content = cleanString(action?.payload?.draft ?? action?.payload?.content ?? action?.payload?.text);
      const stale = Boolean(link.stale_at);
      out.push({
        entity_type: "pi_action_proposal",
        entity_id: proposal.id,
        status: proposal.status,
        content,
        target_label: chat ? `${chat.source} · ${chat.label || chat.chat_key}` : proposal.summary,
        stale,
        stale_at: link.stale_at,
        stale_reason: link.stale_reason,
        sendable: proposal.status === "proposed" && action?.type === "message.reply_draft" && !stale && content !== "",
        editable: proposal.status === "proposed" && action?.type === "message.reply_draft" && !stale
      });
    } else if (link.entity_type === "im_reply_draft") {
      const draftId = Number(link.entity_id);
      if (!Number.isSafeInteger(draftId) || draftId <= 0) continue;
      const draft = getImReplyDraft(db, draftId);
      if (!draft) continue;
      const stale = Boolean(link.stale_at);
      out.push({
        entity_type: "im_reply_draft",
        entity_id: String(draft.id),
        status: draft.status,
        content: draft.content,
        target_label: `${draft.source} · ${draft.target_chat_id}`,
        stale,
        stale_at: link.stale_at,
        stale_reason: link.stale_reason,
        sendable: draft.status === "pending" && !stale && draft.content.trim() !== "",
        editable: false
      });
    }
  }
  return out;
}

function hydrateMatterIssues(db: RunnerDatabase, links: MatterLink[]): MatterIssueSummary[] {
  const seen = new Set<number>();
  const out: MatterIssueSummary[] = [];
  for (const link of links) {
    if (link.entity_type !== "issue") continue;
    const issueId = Number(link.entity_id);
    if (!Number.isSafeInteger(issueId) || issueId <= 0 || seen.has(issueId)) continue;
    seen.add(issueId);
    const issue = getIssue(db, issueId);
    if (!issue) continue;
    out.push({ id: issue.id, title: issue.title, status: issue.status, project_id: issue.project_id });
  }
  return out;
}

/** v0.4.0 M3.4：主人纠正一条自动代发的事实告知。网页和手机（/api/app/matters/:id/fact-notice/correct）共用。 */
export async function factNoticeCorrectionResponse(context: PiMattersRouteContext, request: Request): Promise<Response> {
  const actor = requireAutonomyUser(request);
  const id = parseMatterId(request);
  const body = await objectBody(request);
  const proposalId = cleanString(body.proposal_id);
  if (!proposalId) throw new HttpError(400, "proposal_id is required");
  try {
    const result = correctFactNotice(context.database, { matterId: id, proposalId, note: cleanString(body.note), actor });
    context.bus?.publish({ type: "app.feed_changed" });
    return json({ ok: true, ...result });
  } catch (error) {
    if (error instanceof FactNoticeNotFound) throw new HttpError(404, error.message);
    throw mapMatterWriteError(error);
  }
}

function parseMatterId(request: Request): number {
  const parts = new URL(request.url).pathname.split("/").filter(Boolean);
  const id = Number(parts[parts.indexOf("matters") + 1]);
  if (!Number.isSafeInteger(id) || id <= 0) throw new HttpError(400, "invalid matter id");
  return id;
}

function mapMatterWriteError(error: unknown): Error {
  if (error instanceof HttpError) return error;
  if (error instanceof MatterError) return new HttpError(404, error.message);
  if (error instanceof Error && error.message.includes("not found")) return new HttpError(404, error.message);
  if (error instanceof Error) return new HttpError(400, error.message);
  return new HttpError(400, "matter operation failed");
}
