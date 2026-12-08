/** 简报正文的确定性兜底：无模型或生成失败时直接发事实清单，结构与模型正文一致。事实见 `briefFacts.ts`。 */
import type { BriefFacts, BriefKind } from "./briefFacts.ts";
import { bt } from "../../i18n/text.ts";

export type BriefFormatOptions = { assistantName?: string; timeZone?: string };

const PLUGIN_STATE_LABELS = (): Record<string, string> => ({ degraded: bt("b.pi.briefs.briefFormat.1"), unhealthy: bt("b.pi.briefs.briefFormat.2"), failed: bt("b.pi.briefs.briefFormat.3"), stopped: bt("b.pi.briefs.briefFormat.4"), offline: bt("b.pi.briefs.briefFormat.5") });

export function briefTitle(kind: BriefKind): string {
  return kind === "morning" ? bt("b.pi.briefs.briefFormat.6") : kind === "evening" ? bt("b.pi.briefs.briefFormat.7") : bt("b.pi.briefs.briefFormat.8");
}

/** 有没有值得讲的健康变化：新出现 / 状态变化的插件异常，或断档变多了。 */
export function healthNews(facts: BriefFacts): boolean {
  return facts.health.unhealthy_plugins.some((item) => item.is_new) || facts.health.gaps_new;
}

/** 事实清单是否为空（没有任何值得一提的事）。持续中的插件异常不算新事。 */
export function factsAreEmpty(facts: BriefFacts): boolean {
  const { engineering: work } = facts;
  return [facts.pending, facts.notices, facts.todos, facts.forgotten, facts.stalled, facts.inbox.due_today, facts.people, facts.matter_updates ?? [], facts.auto_done, facts.failed,
    work.completed, work.running, work.stuck, work.held_project_summaries ?? [], facts.own_sessions,
    facts.owner_matters ?? [], facts.waiting_on_others ?? [], facts.fact_notices ?? [], facts.awaiting_deployment ?? []].every((list) => list.length === 0)
    && !healthNews(facts);
}

/** 真正等你拍板的事；候选技能单列「想学」，不算在内。 */
function decisions(facts: BriefFacts): BriefFacts["pending"] {
  return facts.pending.filter((item) => !item.skill_candidate);
}

/** 开头那一句：最该先看的那件事（确定性兜底；模型写正文时自己挑）。 */
function headline(facts: BriefFacts): string {
  const lead = facts.kind === "evening" ? bt("b.pi.briefs.briefFormat.9") : bt("b.pi.briefs.briefFormat.10");
  const urgent = facts.notices.find((item) => item.urgent);
  const todo = facts.todos.find((item) => item.due_at) ?? facts.todos[0];
  const [due] = facts.inbox.due_today;
  const [stuck] = facts.engineering.stuck;
  const [session] = facts.own_sessions;
  const line = urgent ? urgent.text
    : decisions(facts).length > 0 ? bt("b.pi.briefs.briefFormat.11", { length: decisions(facts).length })
    : todo ? `${todo.who ? `${todo.who} · ` : ""}${todo.title}`
    : due ? bt("b.pi.briefs.briefFormat.12", { title: due.title })
    : stuck ? bt("b.pi.briefs.briefFormat.13", { id: stuck.id, title: stuck.title })
    : session ? bt("b.pi.briefs.briefFormat.14", { agent: session.agent })
    : "";
  if (line) return bt("b.pi.briefs.briefFormat.15", { lead, line });
  return facts.kind === "evening" ? bt("b.pi.briefs.briefFormat.16") : bt("b.pi.briefs.briefFormat.17");
}

export function formatFacts(facts: BriefFacts, options: BriefFormatOptions = {}): string {
  const title = briefTitle(facts.kind);
  if (factsAreEmpty(facts)) return bt("b.pi.briefs.briefFormat.18", { title });
  const name = options.assistantName || bt("b.pi.briefs.briefFormat.19");
  const when = (iso: string, withDate = false) => clock(iso, options.timeZone, withDate);
  const section = (heading: string, lines: string[]) => lines.length > 0 ? [heading, ...lines].join("\n") : "";

  const waiting: string[] = [];
  const pending = decisions(facts);
  if (pending.length > 0) {
    const showShortNo = facts.commands_enabled !== false;
    waiting.push(
      bt("b.pi.briefs.briefFormat.20", { pendingLength: pending.length }),
      ...pending.map((item) => showShortNo ? `#${item.short_no} ${item.summary}` : `- ${item.summary}`),
      facts.commands_enabled === false ? bt("b.pi.briefs.briefFormat.21", { name }) : bt("b.pi.briefs.briefFormat.22")
    );
  }
  const learning = facts.pending.filter((item) => item.skill_candidate);
  if (learning.length > 0) {
    waiting.push(bt("b.pi.briefs.briefFormat.23", { name, learningLength: learning.length }), ...learning.map((item) => {
      const count = item.skill_candidate!.evidence_count;
      return bt("b.pi.briefs.briefFormat.25", { short_no: item.short_no, summary: item.summary, value: count > 0 ? bt("b.pi.briefs.briefFormat.24", { count }) : "" });
    }));
  }
  if (facts.notices.length > 0) waiting.push(bt("b.pi.briefs.briefFormat.26", { name }), ...facts.notices.map((item) => `- ${item.urgent ? bt("b.pi.briefs.briefFormat.27") : ""}${item.text}`));
  if (facts.todos.length > 0) {
    waiting.push(bt("b.pi.briefs.briefFormat.28", { todosLength: facts.todos.length }), ...facts.todos.map((item) =>
      `- ${item.who ? `${item.who} · ` : ""}${item.title}${item.due_at ? bt("b.pi.briefs.briefFormat.29", { when: when(item.due_at, true) }) : ""}`));
  }
  if (facts.forgotten.length > 0) waiting.push(bt("b.pi.backstop.forgotten"), ...facts.forgotten.map((item) => `- ${item.who ? `${item.who} · ` : ""}${item.title}`));
  if (facts.stalled.length > 0) waiting.push(bt("b.pi.backstop.stalled"), ...facts.stalled.map((item) =>
    bt("b.pi.backstop.stalledLine", { who: item.who ? `${item.who} · ` : "", title: item.title, remaining: item.remaining ? bt("b.pi.backstop.stalledRemaining", { remaining: item.remaining }) : "", at: when(item.at, true), agent: item.agent })));
  if (facts.inbox.due_today.length > 0) waiting.push(bt("b.pi.briefs.briefFormat.30"), ...facts.inbox.due_today.map((item) => `- ${when(item.due_at)} ${item.title}`));

  const work = facts.engineering;
  const doing = [
    ...(facts.matter_updates ?? []).map((item) => `- ${item.text}`),
    ...(facts.owner_matters ?? []).map((item) => bt("b.pi.briefs.briefFormat.53", { title: item.title, status: matterStatusLabel(item.status) })),
    ...work.completed.map((item) => bt("b.pi.briefs.briefFormat.31", { id: item.id, title: item.title })),
    ...work.running.map((item) => bt("b.pi.briefs.briefFormat.32", { id: item.id, title: item.title })),
    ...work.stuck.map((item) => bt("b.pi.briefs.briefFormat.35", { id: item.id, title: item.title, value: item.status === "needs_user" ? bt("b.pi.briefs.briefFormat.33") : bt("b.pi.briefs.briefFormat.34") })),
    ...facts.auto_done.map((item) => bt("b.pi.briefs.briefFormat.36", { summary: item.summary })),
    ...facts.failed.map((item) => bt("b.pi.briefs.briefFormat.38", { value: item.status === "unknown" ? bt("b.pi.briefs.briefFormat.37") : "", summary: item.summary })),
    ...(work.held_project_summaries ?? []).map((item) => `- ${item.summary}`),
    ...facts.own_sessions.map((item) => bt("b.pi.briefs.briefFormat.40", { agent: item.agent, value: item.project ? bt("b.pi.briefs.briefFormat.39", { project: item.project }) : "", headline: item.headline }))
  ];

  const attention = facts.health.unhealthy_plugins.map((item) => {
    const state = PLUGIN_STATE_LABELS()[item.state] ?? item.state;
    return item.is_new
      ? bt("b.pi.briefs.briefFormat.42", { id: item.id, state, value: item.reason ? bt("b.pi.briefs.briefFormat.41", { reason: item.reason }) : "" })
      : bt("b.pi.briefs.briefFormat.43", { id: item.id, when: when(item.since, true), state });
  });
  if (facts.health.gaps_new) {
    const detail = facts.health.gap_plugins?.length
      ? `（${facts.health.gap_plugins.map((p) => `${p.id} ${p.count} 段`).join("、")}，可在「消息源」里重试补拉）`
      : "";
    attention.push(`${bt("b.pi.briefs.briefFormat.44", { open_gaps: facts.health.open_gaps })}${detail}`);
  }

  return [
    bt("b.pi.briefs.briefFormat.45", { title, headline: headline(facts) }),
    section(facts.kind === "evening" ? bt("b.pi.briefs.briefFormat.46") : bt("b.pi.briefs.briefFormat.47"), waiting),
    section(bt("b.pi.briefs.briefFormat.48"), [
      ...facts.people.map((item) => bt("b.pi.briefs.briefFormat.50", { who: item.who, value: item.updates.join(bt("b.pi.briefs.briefFormat.49")) })),
      ...(facts.waiting_on_others ?? []).map((item) => bt("b.pi.briefs.briefFormat.54", { title: item.title, when: when(item.since, true) }))
    ]),
    section(bt("b.pi.briefs.briefFormat.51", { name }), doing),
    section(bt("b.pi.issues.devDeploymentFollowup.pending"), (facts.awaiting_deployment ?? []).map((item) => `#${item.id} ${item.title}`)),
    section(bt("b.pi.briefs.briefFormat.55", { name }), (facts.fact_notices ?? []).map((item) => bt("b.pi.briefs.briefFormat.56", { to: item.to || "?", text: item.text }))),
    section(bt("b.pi.briefs.briefFormat.52"), attention)
  ].filter(Boolean).join("\n\n");
}

function matterStatusLabel(status: string): string {
  const key = ({ waiting_user: 57, waiting_others: 58, in_progress: 59 } as Record<string, number>)[status];
  return key ? bt(`b.pi.briefs.briefFormat.${key}`) : bt("b.pi.briefs.briefFormat.59");
}

function clock(iso: string, timeZone: string | undefined, withDate: boolean): string {
  const at = new Date(iso);
  if (!Number.isFinite(at.getTime())) return iso;
  try {
    return new Intl.DateTimeFormat("zh-CN", {
      timeZone, hour12: false, hour: "2-digit", minute: "2-digit", ...(withDate ? { month: "numeric", day: "numeric" } : {})
    }).format(at);
  } catch {
    return iso;
  }
}
