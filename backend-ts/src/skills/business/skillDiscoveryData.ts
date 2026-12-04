/**
 * ADR-XW-0101 第 3、7 节：每 2 天总结时给模型看的依据。只读数据库，不调模型。
 *
 * - 分组：最近 2 天里被分拣出、且用户本人处理过（批准、发送、自己回复、自己办了）的请求，
 *   按发送人（没有发送人时按会话）分组；同一组 ≥ 2 次才算一类事情。
 * - 命令：同期玄武经 host_shell 替用户跑过、已完成的命令（技能命令只能照这些写）。
 * - 任务：同期建出、交给 coding agent 的任务（用户的「上线」多半是这样办的；技能派活照这些写）。
 * - 修订：已授权业务技能在同期的失败、被拒、被标"做错了"、起草的回复被驳回，附技能现在的全文。
 * - 只有说明的技能：用户留下了、但没有行动清单的技能；任务里能对上时玄武给它补派活（用户 2026-11-19 要求玄武自己做）。
 */
import type { RunnerDatabase } from "../../db/database.ts";
import { getActionProposal } from "../../db/repositories/pi/actionProposals.ts";
import { getInboxChat } from "../../db/repositories/inbox/inboxChats.ts";
import { findInboxPerson } from "../../db/repositories/inbox/inboxPeople.ts";
import { redactSensitiveText } from "../../util/redact.ts";
import type { SkillActions } from "./skillActions.ts";
import { authorizedBusinessSkills } from "./skillGrants.ts";
import { installedByID, installedContent } from "./skillCandidates.ts";
import { bt } from "../../i18n/text.ts";

export const SKILL_DISCOVERY_WINDOW_MS = 2 * 86_400_000;
export const SKILL_DISCOVERY_MIN_OCCURRENCES = 2;

export type DiscoveryItem = { at: string; request: string; conclusion: string; handled: string; self_reply: string };
export type DiscoveryGroup = {
  key: string; source: string; chat_id: number; chat_label: string; sender_key: string; sender_label: string; items: DiscoveryItem[];
};
export type DiscoveryCommand = { at: string; command: string; cwd: string; reason: string };
export type DiscoveryIssue = { at: string; issue_id: number; project_id: string; title: string; body: string; status: string };
/** current 是技能现在的全文：修订要给完整的新 skill_md / actions_json，没有原文模型只能凭空重写（2026-11-23 因此缺了 schema_version 被拒）。 */
export type DiscoveryRevision = {
  skill_key: string; skill_id: string; problems: { at: string; kind: string; detail: string }[];
  current: { skill_md: string; actions_json: string };
};
export type DiscoveryKnowledgeSkill = { skill_key: string; skill_id: string; description: string; skill_md: string };
export type DiscoveryInput = { since: string; groups: DiscoveryGroup[]; commands: DiscoveryCommand[]; issues: DiscoveryIssue[]; knowledge_only: DiscoveryKnowledgeSkill[]; revisions: DiscoveryRevision[]; installed: { id: string; summary: string }[] };

type DecisionRow = { id: number; inbox_chat_id: number; conclusion: string; reason: string; purpose: string; event_ids_json: string; proposal_id: string; created_at: string };
type EventRow = { id: number; sender_key: string; is_self: number; content: string; occurred_at: string };

export function collectDiscoveryInput(db: RunnerDatabase, now = new Date()): DiscoveryInput {
  const since = new Date(now.getTime() - SKILL_DISCOVERY_WINDOW_MS).toISOString();
  const groups = new Map<string, DiscoveryGroup>();
  const decisions = db.sqlite.query<DecisionRow, [string]>(
    `select id, inbox_chat_id, conclusion, reason, purpose, event_ids_json, proposal_id, created_at from inbox_decisions
     where created_at>=? and status<>'superseded' and conclusion not in ('remember','superseded','needs_review')
       and not (conclusion='ignore' and reason<>'self_handled') order by id`
  ).all(since);
  for (const decision of decisions) {
    const chat = getInboxChat(db, decision.inbox_chat_id);
    if (!chat) continue;
    const ids = parseIds(decision.event_ids_json);
    const events = ids.length ? db.sqlite.query<EventRow, number[]>(
      `select id, sender_key, is_self, content, occurred_at from external_events where id in (${ids.map(() => "?").join(",")}) order by id`
    ).all(...ids) : [];
    const request = events.find((event) => !event.is_self);
    const selfReply = firstSelfReplyAfter(db, chat.id, Math.max(0, ...ids));
    const handled = handledBy(db, decision, selfReply);
    if (!request || !handled) continue;
    const senderKey = request.sender_key;
    const key = senderKey ? `person:${chat.source}:${senderKey}` : `chat:${chat.id}`;
    const group = groups.get(key) ?? {
      key, source: chat.source, chat_id: chat.id, chat_label: chat.label || chat.chat_key, sender_key: senderKey,
      sender_label: senderKey ? findInboxPerson(db, chat.source, senderKey)?.display_name || senderKey : "", items: []
    };
    group.items.push({
      at: decision.created_at, request: clip(request.content, 300), conclusion: `${decision.conclusion}${decision.purpose ? bt("b.skills.business.skillDiscoveryData.1", { clip: clip(decision.purpose, 120) }) : ""}`,
      handled, self_reply: clip(selfReply, 300)
    });
    groups.set(key, group);
  }
  return {
    since,
    groups: [...groups.values()].filter((group) => group.items.length >= SKILL_DISCOVERY_MIN_OCCURRENCES).slice(0, 12),
    commands: db.sqlite.query<{ created_at: string; payload_json: string }, [string]>(
      "select created_at, payload_json from pi_actions where action_type='host.shell_exec' and status='completed' and created_at>=? order by created_at limit 40"
    ).all(since).map((row) => {
      const payload = parseObject(row.payload_json);
      return { at: row.created_at, command: clip(String(payload.command ?? ""), 400), cwd: clip(String(payload.cwd ?? ""), 200), reason: clip(String(payload.reason ?? ""), 200) };
    }).filter((item) => item.command),
    issues: db.sqlite.query<{ id: number; project_id: string; title: string; description: string; status: string; created_at: string }, [string]>(
      "select id, project_id, title, description, status, created_at from issues where created_at>=? and status<>'cancelled' order by created_at limit 30"
    ).all(since).map((row) => ({
      at: row.created_at, body: clip(row.description, 400), issue_id: row.id, project_id: row.project_id, status: row.status, title: clip(row.title, 120)
    })),
    knowledge_only: knowledgeOnlySkills(db),
    revisions: collectRevisionProblems(db, since),
    installed: authorizedBusinessSkills(db).map(({ skill, actions }) => ({ id: skill.id, summary: actions.trigger.summary }))
  };
}

/** 用户留下了、但还没有行动清单的技能（每个技能取最近一次留下的候选）。 */
function knowledgeOnlySkills(db: RunnerDatabase): DiscoveryKnowledgeSkill[] {
  const ids = db.sqlite.query<{ skill_id: string }, []>("select distinct skill_id from pi_skill_candidates where status='kept' order by skill_id").all();
  return ids.flatMap(({ skill_id }) => {
    const skill = installedByID(db, skill_id);
    if (!skill || !skill.enabled) return [];
    const content = installedContent(db, skill);
    if (content.actions_json.trim()) return [];
    const description = /^description:\s*(.+)$/m.exec(content.skill_md)?.[1]?.trim() ?? "";
    return [{ skill_key: skill.key, skill_id: skill.id, description: clip(description, 200), skill_md: clip(content.skill_md, 3000) }];
  }).slice(0, 10);
}

/** 某个分组键在某时刻之后又出现了几次（删除后要有 2 次新依据才再提）。 */
export function groupOccurrencesSince(input: DiscoveryInput, key: string, iso: string): number {
  return input.groups.find((group) => group.key === key)?.items.filter((item) => item.at > iso).length ?? 0;
}

function collectRevisionProblems(db: RunnerDatabase, since: string): DiscoveryRevision[] {
  const result: DiscoveryRevision[] = [];
  for (const { skill, actions } of authorizedBusinessSkills(db)) {
    const problems: DiscoveryRevision["problems"] = [];
    const runs = db.sqlite.query<{ id: string; status: string; result_json: string; created_at: string; payload_json: string }, [string, string]>(
      `select id, status, result_json, created_at, payload_json from pi_actions where action_type='skill.run' and created_at>=?
         and json_valid(payload_json) and json_extract(payload_json,'$.skill_key')=?`
    ).all(since, skill.key);
    for (const run of runs) {
      if (run.status === "failed") problems.push({ at: run.created_at, kind: "failed", detail: clip(String(parseObject(run.result_json).error ?? bt("b.skills.business.skillDiscoveryData.2")), 300) });
      if (run.status === "rejected" || run.status === "denied") problems.push({ at: run.created_at, kind: "rejected", detail: bt("b.skills.business.skillDiscoveryData.3") });
      const flagged = db.sqlite.query<{ reason: string }, [string]>("select reason from pi_action_events where action_id=? and event_type='inbox.autonomy_flagged'").get(run.id);
      if (flagged) problems.push({ at: run.created_at, kind: "flagged", detail: clip(flagged.reason, 300) });
      problems.push(...rejectedSkillReplies(db, run.id));
    }
    const rejected = db.sqlite.query<{ decision_reason: string; updated_at: string }, [string, string]>(
      `select decision_reason, updated_at from pi_action_proposals where resolution='corrected' and updated_at>=? and actions_json like ?`
    ).all(since, `%"skill_key":"${skill.key}"%`);
    for (const row of rejected) problems.push({ at: row.updated_at, kind: "card_rejected", detail: clip(row.decision_reason || bt("b.skills.business.skillDiscoveryData.4"), 300) });
    // 有真问题时先修问题，拆条件下次再说。
    if (problems.length === 0) problems.push(...missingSplit(db, actions));
    if (problems.length) result.push({ skill_key: skill.key, skill_id: skill.id, problems: problems.slice(0, 10), current: installedContent(db, skill) });
  }
  return result;
}

export const SKILL_NEEDS_SPLIT = "needs_split";
const SPLIT_MIN_CASES = 3;

/** 旧清单只有 summary，宽了会乱自动、严了分拣认不出。有足够先例时给模型看，补上 matches（ADR-XW-0103 §7.6）。 */
function missingSplit(db: RunnerDatabase, actions: SkillActions): DiscoveryRevision["problems"] {
  if (actions.trigger.matches) return [];
  const people = actions.trigger.people.map((person) => `${person.source}:${person.sender_key}`);
  if (people.length === 0) return [];
  const cases = db.sqlite.query<{ excerpt: string; action_label: string; occurred_at: string }, string[]>(
    `select excerpt, action_label, occurred_at from handling_cases where state='settled' and excluded=0 and message_kind='deliver' and excerpt<>''
       and person_key in (${people.map(() => "?").join(",")}) order by occurred_at desc limit 8`
  ).all(...people);
  return cases.length < SPLIT_MIN_CASES ? [] : cases.map((item) => ({ at: item.occurred_at, kind: SKILL_NEEDS_SPLIT, detail: clip(`${item.excerpt} → ${item.action_label}`, 300) }));
}

/**
 * 技能起草的回复被用户驳回：草稿是单独的提案（skill_run_id = skill_run:<动作 id>），技能卡本身是批准的，
 * 只看技能卡就发现不了。带上草稿原文和用户之后在会话里实际说的话，修订才知道该怎么改
 * （2026-11-23：「已建任务 ##1141，交给 Codex 部署到 Dev」被驳回两次，修订依据里一条都没有）。
 */
function rejectedSkillReplies(db: RunnerDatabase, actionId: string): DiscoveryRevision["problems"] {
  const rows = db.sqlite.query<{ actions_json: string; resolution: string; updated_at: string }, [string]>(
    "select actions_json, resolution, updated_at from pi_action_proposals where skill_run_id=? and status='rejected'"
  ).all(`skill_run:${actionId}`);
  return rows.flatMap(row => {
    const action = (parseActions(row.actions_json)[0] ?? {}) as { type?: unknown; payload?: Record<string, unknown> };
    if (action.type !== "message.reply_draft") return [];
    const payload = action.payload ?? {};
    const said = firstSelfReplyAfter(db, Number(payload.inbox_chat_id) || 0, Number(payload.external_event_id) || 0);
    // 没说不对、也没看到他实际怎么回：不知道草稿为什么没用上，不当修订依据。
    if (!said && row.resolution !== "corrected") return [];
    const detail = bt("b.skills.business.skillDiscoveryData.5", { clip: clip(String(payload.draft ?? ""), 120) })
      + (said ? bt("b.skills.business.skillDiscoveryData.6", { clip: clip(said, 150) }) : bt("b.skills.business.skillDiscoveryData.7"));
    return [{ at: row.updated_at, kind: "reply_rejected", detail: clip(detail, 300) }];
  });
}

/** 用户本人怎么处理的；没处理返回空串。 */
function handledBy(db: RunnerDatabase, decision: DecisionRow, selfReply: string): string {
  if (decision.conclusion === "ignore") return bt("b.skills.business.skillDiscoveryData.8");
  const proposal = decision.proposal_id ? getActionProposal(db, decision.proposal_id) : null;
  if (proposal?.status === "approved") return proposal.actions[0]?.type === "message.reply_draft" ? bt("b.skills.business.skillDiscoveryData.9") : bt("b.skills.business.skillDiscoveryData.10");
  if (proposal?.resolution === "handled_by_user" || proposal?.resolution === "edited") return bt("b.skills.business.skillDiscoveryData.8");
  return selfReply ? bt("b.skills.business.skillDiscoveryData.11") : "";
}

function firstSelfReplyAfter(db: RunnerDatabase, chatId: number, afterId: number): string {
  if (!afterId) return "";
  return db.sqlite.query<{ content: string }, [number, number]>(
    "select content from external_events where inbox_chat_id=? and id>? and is_self=1 order by id limit 1"
  ).get(chatId, afterId)?.content ?? "";
}

function parseIds(text: string): number[] {
  try { const value = JSON.parse(text); return Array.isArray(value) ? value.map(Number).filter((id) => Number.isSafeInteger(id) && id > 0) : []; } catch { return []; }
}

function parseActions(text: string): unknown[] {
  try { const value = JSON.parse(text); return Array.isArray(value) ? value : []; } catch { return []; }
}

function parseObject(text: string): Record<string, unknown> {
  try { const value = JSON.parse(text); return value && typeof value === "object" && !Array.isArray(value) ? value : {}; } catch { return {}; }
}

function clip(text: string | null | undefined, max: number): string {
  return redactSensitiveText(String(text ?? "").replace(/\s+/g, " ").trim()).slice(0, max);
}
