/** 简报正文的确定性兜底：无模型或生成失败时直接发事实清单，结构与模型正文一致。事实见 `briefFacts.ts`。 */
import type { BriefFacts, BriefKind } from "./briefFacts.ts";

export type BriefFormatOptions = { assistantName?: string; timeZone?: string };

const PLUGIN_STATE_LABELS: Record<string, string> = { degraded: "降级", unhealthy: "异常", failed: "故障", stopped: "停了", offline: "离线" };

export function briefTitle(kind: BriefKind): string {
  return kind === "morning" ? "早报" : kind === "evening" ? "晚报" : "简报";
}

/** 有没有值得讲的健康变化：新出现 / 状态变化的插件异常，或断档变多了。 */
export function healthNews(facts: BriefFacts): boolean {
  return facts.health.unhealthy_plugins.some((item) => item.is_new) || facts.health.gaps_new;
}

/** 事实清单是否为空（没有任何值得一提的事）。持续中的插件异常不算新事。 */
export function factsAreEmpty(facts: BriefFacts): boolean {
  const { engineering: work } = facts;
  return [facts.pending, facts.notices, facts.todos, facts.inbox.due_today, facts.people, facts.auto_done, facts.failed,
    work.completed, work.running, work.stuck, work.held_project_summaries ?? [], facts.own_sessions].every((list) => list.length === 0)
    && !healthNews(facts);
}

/** 真正等你拍板的事；候选技能单列「想学」，不算在内。 */
function decisions(facts: BriefFacts): BriefFacts["pending"] {
  return facts.pending.filter((item) => !item.skill_candidate);
}

/** 开头那一句：最该先看的那件事（确定性兜底；模型写正文时自己挑）。 */
function headline(facts: BriefFacts): string {
  const lead = facts.kind === "evening" ? "还等你的" : "今天先看";
  const urgent = facts.notices.find((item) => item.urgent);
  const todo = facts.todos.find((item) => item.due_at) ?? facts.todos[0];
  const [due] = facts.inbox.due_today;
  const [stuck] = facts.engineering.stuck;
  const [session] = facts.own_sessions;
  const line = urgent ? urgent.text
    : decisions(facts).length > 0 ? `${decisions(facts).length} 件事等你拍板。`
    : todo ? `${todo.who ? `${todo.who} · ` : ""}${todo.title}`
    : due ? `今天到期的提醒「${due.title}」`
    : stuck ? `#${stuck.id} ${stuck.title} 卡住了。`
    : session ? `你的 ${session.agent} 会话停下来等你。`
    : "";
  if (line) return `${lead}：${line}`;
  return facts.kind === "evening" ? "今天没有要你接着处理的事。" : "今天没有急事。";
}

export function formatFacts(facts: BriefFacts, options: BriefFormatOptions = {}): string {
  const title = briefTitle(facts.kind);
  if (factsAreEmpty(facts)) return `${title}：这段时间没有新的事。`;
  const name = options.assistantName || "玄武";
  const when = (iso: string, withDate = false) => clock(iso, options.timeZone, withDate);
  const section = (heading: string, lines: string[]) => lines.length > 0 ? [heading, ...lines].join("\n") : "";

  const waiting: string[] = [];
  const pending = decisions(facts);
  if (pending.length > 0) {
    waiting.push(`等你拍板（${pending.length}）：`, ...pending.map((item) => `#${item.short_no} ${item.summary}`),
      facts.commands_enabled === false ? `请到${name}网页的待你处理查看和决定。` : "回复「批准 编号」「驳回 编号」「已处理 编号」，或「批准 编号 以后自动」。");
  }
  const learning = facts.pending.filter((item) => item.skill_candidate);
  if (learning.length > 0) {
    waiting.push(`${name}想学（${learning.length}）：`, ...learning.map((item) => {
      const count = item.skill_candidate!.evidence_count;
      return `#${item.short_no} ${item.summary}（${count > 0 ? `从你 ${count} 次处理里总结的做法，` : ""}可以留下或删掉，不急）`;
    }));
  }
  if (facts.notices.length > 0) waiting.push(`${name}找过你：`, ...facts.notices.map((item) => `- ${item.urgent ? "[紧急] " : ""}${item.text}`));
  if (facts.todos.length > 0) {
    waiting.push(`你答应过 / 要做的（${facts.todos.length}）：`, ...facts.todos.map((item) =>
      `- ${item.who ? `${item.who} · ` : ""}${item.title}${item.due_at ? `（${when(item.due_at, true)} 前）` : ""}`));
  }
  if (facts.inbox.due_today.length > 0) waiting.push("今天到期的提醒：", ...facts.inbox.due_today.map((item) => `- ${when(item.due_at)} ${item.title}`));

  const work = facts.engineering;
  const doing = [
    ...work.completed.map((item) => `- 完成 #${item.id} ${item.title}`),
    ...work.running.map((item) => `- 进行中 #${item.id} ${item.title}`),
    ...work.stuck.map((item) => `- 卡住 #${item.id} ${item.title}（${item.status === "needs_user" ? "等你" : "失败"}）`),
    ...facts.auto_done.map((item) => `- 自动做了：${item.summary}`),
    ...facts.failed.map((item) => `- 没做成${item.status === "unknown" ? "（结果未知）" : ""}：${item.summary}`),
    ...(work.held_project_summaries ?? []).map((item) => `- ${item.summary}`),
    ...facts.own_sessions.map((item) => `- 你的 ${item.agent} 会话${item.project ? `（${item.project}）` : ""}停下来等你：${item.headline}`)
  ];

  const attention = facts.health.unhealthy_plugins.map((item) => {
    const state = PLUGIN_STATE_LABELS[item.state] ?? item.state;
    return item.is_new
      ? `- 插件 ${item.id}：${state}${item.reason ? `（${item.reason}）` : ""}`
      : `- 插件 ${item.id} 从 ${when(item.since, true)} 起一直${state}，还没恢复`;
  });
  if (facts.health.gaps_new) attention.push(`- 消息可能有漏收（${facts.health.open_gaps} 段断档）`);

  return [
    `${title}：${headline(facts)}`,
    section(facts.kind === "evening" ? "还等你的：" : "今天等你的：", waiting),
    section("同事那边：", facts.people.map((item) => `- ${item.who}：${item.updates.join("；")}`)),
    section(`${name}在替你做的：`, doing),
    section("需要注意：", attention)
  ].filter(Boolean).join("\n\n");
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
