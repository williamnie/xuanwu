#!/usr/bin/env bun
/**
 * v0.4.0 验收指标基线与前后对比脚本（T10）。
 *
 * 严格只读打开 hub SQLite 数据库，按 docs/next-version-outline-2026-12-05.md §7
 * 统计推送、草稿、主对话活跃度、假完成/返工信号、记忆与收件箱健康度、模型 Token 观测，
 * 并支持保存快照与 --compare 前后对比。
 */
import { Database } from "bun:sqlite";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, resolve } from "node:path";

export type MetricsSnapshot = {
  schema_version: "xw.v04-metrics.v1";
  generated_at: string;
  db_path: string;
  window: {
    since: string;
    until: string;
    days: number;
  };
  pushes: {
    total: number;
    per_day: number;
    active_days: number;
    per_active_day: number;
    action_required: number;
    action_required_ratio: number;
    completion_only_pushes: number;
    by_category: Record<string, number>;
  };
  drafts: {
    total_decided: number;
    approved_as_is: number;
    edited_or_corrected: number;
    handled_by_user: number;
    unused: number;
    direct_send_ratio: number | null;
    stale_or_overdue_count: number;
    stale_source: "matter_links" | "proposal_age_proxy";
  };
  user_engagement: {
    user_messages_total: number;
    assistant_messages_total: number;
    user_messages_per_week: number;
    non_work_messages_est: number;
    non_work_per_week_est: number;
  };
  delivery_trust: {
    issues_completed: number;
    issues_reopened_or_retried: number;
    matter_redispatches: number;
    matter_reopened: number;
    owner_amendments: number;
    note: string;
  };
  inbox_and_memory: {
    attention_by_status: Record<string, number>;
    memory_total_all: number;
    memory_active: number;
    memory_imported_code_notes_all: number;
    memory_imported_code_notes_active: number;
    memory_personal_preferences: number;
    memory_by_source_type: Record<string, number>;
  };
  model_usage: {
    calls_total: number;
    calls_per_day: number;
    input_tokens_total: number;
    output_tokens_total: number;
    total_tokens_per_day: number;
    by_purpose: Record<string, { calls: number; input_tokens: number; output_tokens: number }>;
    by_model: Record<string, { calls: number; input_tokens: number; output_tokens: number }>;
  };
  matters: {
    available: boolean;
    total: number;
    by_status: Record<string, number>;
    events_by_outcome: Record<string, number>;
  };
};

export type CollectOptions = {
  dbPath: string;
  since?: string;
  until?: string;
  days?: number;
};

const ACTION_REQUIRED_CATEGORIES = new Set([
  "inbox",
  "proposal_other",
  "proposal_completion_reply",
  "action",
  "todo",
  "rule",
  "own_session_link"
]);

const WORK_KEYWORDS = /issue|pr\b|branch|分支|部署|deploy|dev|prod|发布|发版|构建|build|编译|bug|修复|测试|test|codex|claude|仓库|repo|git|commit|merge|合并|钉钉|飞书|发包|apk|aab|testflight|android|ios|前端|后端|接口|api|sql|db|数据库|上线|评审|需求|原型|弹窗|ui|像素|样式|#[0-9]+/i;
const NON_WORK_KEYWORDS = /鱼缸|灯|智能家居|买|电脑|显卡|手机|耳机|价格|比价|免税|旅游|机票|酒店|天气|吃饭|电影|健身|跑步|提醒我喝水|家里|调研一下|github\s*项目|开源项目|推荐/i;

export function defaultHubDbPath(): string {
  const live = resolve(homedir(), "Library/Application Support/xuanwu-bun-live/state/runner.db");
  if (existsSync(live)) return live;
  return resolve(process.cwd(), "data-bun/runner.db");
}

function tableExists(db: Database, name: string): boolean {
  return Boolean(db.query("select 1 from sqlite_master where type='table' and name=?").get(name));
}

function columnExists(db: Database, table: string, column: string): boolean {
  if (!tableExists(db, table)) return false;
  const rows = db.query<{ name: string }, []>(`pragma table_info(${table})`).all();
  return rows.some((row) => row.name === column);
}

function classifyPushCard(cardId: string): string {
  if (cardId.startsWith("agent_session:")) return "agent_session";
  if (cardId.startsWith("contact:app:completion")) return "contact_completion";
  if (cardId.startsWith("contact:app:proactive")) return "contact_proactive";
  if (cardId.startsWith("contact:")) return "contact_other";
  if (cardId.startsWith("proposal:inbox-completion")) return "proposal_completion_reply";
  if (cardId.startsWith("proposal:")) return "proposal_other";
  if (cardId.startsWith("inbox:")) return "inbox";
  if (cardId.startsWith("action:")) return "action";
  if (cardId.startsWith("todo:")) return "todo";
  if (cardId.startsWith("rule:")) return "rule";
  if (cardId.startsWith("own-session-link:")) return "own_session_link";
  if (cardId.startsWith("brief:")) return "brief";
  if (cardId.startsWith("work:")) return "work";
  if (cardId.startsWith("run:")) return "run";
  if (cardId === "push-test") return "push_test";
  return "other";
}

function round(value: number, digits = 2): number {
  const factor = 10 ** digits;
  return Math.round(value * factor) / factor;
}

function isLikelyNonWorkMessage(text: string): boolean {
  const trimmed = text.trim();
  if (!trimmed) return false;
  if (NON_WORK_KEYWORDS.test(trimmed) && !WORK_KEYWORDS.test(trimmed)) return true;
  if (/调研.*github|买.*电脑|鱼缸|智能家居|免税/i.test(trimmed)) return true;
  return false;
}

function sanitizeDbPath(path: string): string {
  const home = homedir();
  return home && path.startsWith(home) ? `~${path.slice(home.length)}` : path;
}

export function collectMetrics(options: CollectOptions): MetricsSnapshot {
  const untilDate = options.until ? new Date(options.until) : new Date();
  const days = options.days ?? 14;
  const sinceDate = options.since ? new Date(options.since) : new Date(untilDate.getTime() - days * 86_400_000);
  const since = sinceDate.toISOString();
  const until = untilDate.toISOString();
  const spanDays = Math.max(1, (untilDate.getTime() - sinceDate.getTime()) / 86_400_000);
  const spanWeeks = Math.max(1 / 7, spanDays / 7);

  const db = new Database(options.dbPath, { readonly: true });
  try {
    // 1. 推送指标
    const byCategory: Record<string, number> = {};
    let totalPushes = 0;
    let actionRequired = 0;
    let completionOnly = 0;
    const pushDays = new Set<string>();
    if (tableExists(db, "app_push_audit")) {
      const rows = db.query<{ card_id: string; created_at: string }, [string, string]>(
        `select card_id, created_at from app_push_audit
         where result='OK' and julianday(created_at)>=julianday(?) and julianday(created_at)<=julianday(?)`
      ).all(since, until);
      for (const row of rows) {
        const cat = classifyPushCard(row.card_id);
        if (cat === "push_test") continue;
        totalPushes++;
        byCategory[cat] = (byCategory[cat] ?? 0) + 1;
        pushDays.add(row.created_at.slice(0, 10));
        if (ACTION_REQUIRED_CATEGORIES.has(cat)) actionRequired++;
        if (cat === "contact_completion" || cat === "work") completionOnly++;
      }
    }

    // 2. 草稿质量与时效
    let approvedAsIs = 0;
    let editedOrCorrected = 0;
    let handledByUser = 0;
    let unused = 0;
    let staleCount = 0;
    let staleSource: "matter_links" | "proposal_age_proxy" = "proposal_age_proxy";
    if (tableExists(db, "pi_action_proposals")) {
      const draftRows = db.query<{ status: string; resolution: string; cnt: number }, [string, string]>(
        `select status, resolution, count(*) as cnt from pi_action_proposals
         where (actions_json like '%reply%' or id like '%reply%')
           and julianday(created_at)>=julianday(?) and julianday(created_at)<=julianday(?)
         group by status, resolution`
      ).all(since, until);
      for (const row of draftRows) {
        if (row.status === "approved") approvedAsIs += row.cnt;
        else if (row.resolution === "edited" || row.resolution === "corrected") editedOrCorrected += row.cnt;
        else if (row.resolution === "handled_by_user") handledByUser += row.cnt;
        else if (row.resolution === "draft_unused") unused += row.cnt;
      }
      if (columnExists(db, "matter_links", "stale_at")) {
        staleSource = "matter_links";
        const row = db.query<{ cnt: number }, [string, string]>(
          `select count(*) as cnt from matter_links
           where role='draft' and stale_at<>''
             and julianday(stale_at)>=julianday(?) and julianday(stale_at)<=julianday(?)`
        ).get(since, until);
        staleCount = row?.cnt ?? 0;
      } else {
        // M1.4 上线前代理口径：停留在 proposed 超过 24 小时未处理的回复草稿
        const overdueCutoff = new Date(untilDate.getTime() - 86_400_000).toISOString();
        const row = db.query<{ cnt: number }, [string, string]>(
          `select count(*) as cnt from pi_action_proposals
           where status='proposed' and (actions_json like '%reply%' or id like '%reply%')
             and julianday(created_at)>=julianday(?) and julianday(created_at)<=julianday(?)`
        ).get(since, overdueCutoff);
        staleCount = row?.cnt ?? 0;
      }
    }
    const directSendDenom = approvedAsIs + editedOrCorrected;
    const directSendRatio = directSendDenom > 0 ? round(approvedAsIs / directSendDenom, 4) : null;

    // 3. 主对话活跃度
    let userMessages = 0;
    let assistantMessages = 0;
    let nonWorkMessages = 0;
    if (tableExists(db, "app_messages")) {
      const msgRows = db.query<{ role: string; text: string }, [string, string]>(
        `select role, text from app_messages
         where julianday(created_at)>=julianday(?) and julianday(created_at)<=julianday(?)`
      ).all(since, until);
      for (const row of msgRows) {
        if (row.role === "user") {
          userMessages++;
          if (isLikelyNonWorkMessage(row.text)) nonWorkMessages++;
        } else {
          assistantMessages++;
        }
      }
    }

    // 4. 交付可信度与返工信号
    let issuesCompleted = 0;
    let issuesReopenedOrRetried = 0;
    if (tableExists(db, "issues")) {
      const doneRow = db.query<{ cnt: number }, [string, string]>(
        `select count(*) as cnt from issues
         where status in ('done','completed')
           and julianday(updated_at)>=julianday(?) and julianday(updated_at)<=julianday(?)`
      ).get(since, until);
      issuesCompleted = doneRow?.cnt ?? 0;
    }
    if (tableExists(db, "issue_runs")) {
      const retryRow = db.query<{ cnt: number }, [string, string]>(
        `select count(distinct issue_id) as cnt from issue_runs
         where attempt > 1
           and julianday(started_at)>=julianday(?) and julianday(started_at)<=julianday(?)`
      ).get(since, until);
      issuesReopenedOrRetried = retryRow?.cnt ?? 0;
    }

    // 5. 收件箱与记忆健康度
    const attentionByStatus: Record<string, number> = {};
    if (tableExists(db, "attention_inbox_items")) {
      const rows = db.query<{ status: string; cnt: number }, [string, string]>(
        `select status, count(*) as cnt from attention_inbox_items
         where julianday(created_at)>=julianday(?) and julianday(created_at)<=julianday(?)
         group by status`
      ).all(since, until);
      for (const row of rows) attentionByStatus[row.status] = row.cnt;
    }
    let memoryTotalAll = 0;
    let memoryActive = 0;
    let memoryImportedAll = 0;
    let memoryImportedActive = 0;
    let memoryPersonalPreferences = 0;
    const memoryBySourceType: Record<string, number> = {};
    if (tableExists(db, "pi_memory_items")) {
      const srcRows = db.query<{ source_type: string; disabled: number; cnt: number }, []>(
        "select coalesce(nullif(source_type,''),'(empty)') as source_type, disabled, count(*) as cnt from pi_memory_items group by source_type, disabled"
      ).all();
      for (const row of srcRows) {
        memoryTotalAll += row.cnt;
        if (row.disabled === 0) {
          memoryActive += row.cnt;
          memoryBySourceType[row.source_type] = (memoryBySourceType[row.source_type] ?? 0) + row.cnt;
        }
        if (row.source_type === "agent_memory_import" || row.source_type === "agent_import") {
          memoryImportedAll += row.cnt;
          if (row.disabled === 0) memoryImportedActive += row.cnt;
        }
      }
      const prefRow = db.query<{ cnt: number }, []>(
        "select count(*) as cnt from pi_memory_items where disabled=0 and scope='global' and kind in ('preference','user_preference','persona','style')"
      ).get();
      memoryPersonalPreferences = prefRow?.cnt ?? 0;
    }

    // 6. 模型 Token 观测
    let callsTotal = 0;
    let inputTokensTotal = 0;
    let outputTokensTotal = 0;
    const byPurpose: Record<string, { calls: number; input_tokens: number; output_tokens: number }> = {};
    const byModel: Record<string, { calls: number; input_tokens: number; output_tokens: number }> = {};
    if (tableExists(db, "pi_action_events")) {
      const callRows = db.query<{ payload_json: string }, [string, string]>(
        `select payload_json from pi_action_events
         where event_type='brain.model_call'
           and julianday(created_at)>=julianday(?) and julianday(created_at)<=julianday(?)`
      ).all(since, until);
      for (const row of callRows) {
        try {
          const payload = JSON.parse(row.payload_json) as Record<string, unknown>;
          const purpose = typeof payload.purpose === "string" && payload.purpose ? payload.purpose : "unknown";
          const model = typeof payload.model === "string" && payload.model ? payload.model : "unknown";
          const inputTokens = Number(payload.input_tokens) || 0;
          const outputTokens = Number(payload.output_tokens) || 0;
          callsTotal++;
          inputTokensTotal += inputTokens;
          outputTokensTotal += outputTokens;
          const p = byPurpose[purpose] ??= { calls: 0, input_tokens: 0, output_tokens: 0 };
          p.calls++;
          p.input_tokens += inputTokens;
          p.output_tokens += outputTokens;
          const m = byModel[model] ??= { calls: 0, input_tokens: 0, output_tokens: 0 };
          m.calls++;
          m.input_tokens += inputTokens;
          m.output_tokens += outputTokens;
        } catch { /* ignore malformed audit rows */ }
      }
    }

    // 7. Matter 新表统计（M1.1 上线后自动启用）
    const mattersAvailable = tableExists(db, "matters");
    let mattersTotal = 0;
    const mattersByStatus: Record<string, number> = {};
    const eventsByOutcome: Record<string, number> = {};
    let matterRedispatches = 0;
    let matterReopened = 0;
    let ownerAmendments = 0;
    if (mattersAvailable) {
      const statusRows = db.query<{ status: string; cnt: number }, [string, string]>(
        `select status, count(*) as cnt from matters
         where julianday(created_at)>=julianday(?) and julianday(created_at)<=julianday(?)
         group by status`
      ).all(since, until);
      for (const row of statusRows) {
        mattersByStatus[row.status] = row.cnt;
        mattersTotal += row.cnt;
      }
      const rdRow = db.query<{ total: number }, [string, string]>(
        `select coalesce(sum(redispatch_count), 0) as total from matters
         where julianday(updated_at)>=julianday(?) and julianday(updated_at)<=julianday(?)`
      ).get(since, until);
      matterRedispatches = rdRow?.total ?? 0;
      if (tableExists(db, "matter_events")) {
        const reopenRow = db.query<{ cnt: number }, [string, string]>(
          `select count(*) as cnt from matter_events
           where kind='reopened' and julianday(created_at)>=julianday(?) and julianday(created_at)<=julianday(?)`
        ).get(since, until);
        matterReopened = reopenRow?.cnt ?? 0;
        if (columnExists(db, "matter_events", "decision_outcome")) {
          const outRows = db.query<{ decision_outcome: string; cnt: number }, [string, string]>(
            `select coalesce(nullif(decision_outcome,''),'pending') as decision_outcome, count(*) as cnt
             from matter_events
             where needs_decision=1 and julianday(created_at)>=julianday(?) and julianday(created_at)<=julianday(?)
             group by decision_outcome`
          ).all(since, until);
          for (const row of outRows) eventsByOutcome[row.decision_outcome] = row.cnt;
        }
      }
      if (tableExists(db, "matter_intents")) {
        const amendRow = db.query<{ cnt: number }, [string, string]>(
          `select count(*) as cnt from matter_intents
           where kind='owner_amendment' and julianday(created_at)>=julianday(?) and julianday(created_at)<=julianday(?)`
        ).get(since, until);
        ownerAmendments = amendRow?.cnt ?? 0;
      }
    }

    return {
      schema_version: "xw.v04-metrics.v1",
      generated_at: new Date().toISOString(),
      db_path: sanitizeDbPath(options.dbPath),
      window: { since, until, days: round(spanDays, 1) },
      pushes: {
        total: totalPushes,
        per_day: round(totalPushes / spanDays),
        active_days: pushDays.size,
        per_active_day: pushDays.size > 0 ? round(totalPushes / pushDays.size) : 0,
        action_required: actionRequired,
        action_required_ratio: totalPushes > 0 ? round(actionRequired / totalPushes, 4) : 0,
        completion_only_pushes: completionOnly,
        by_category: byCategory
      },
      drafts: {
        total_decided: approvedAsIs + editedOrCorrected + handledByUser + unused,
        approved_as_is: approvedAsIs,
        edited_or_corrected: editedOrCorrected,
        handled_by_user: handledByUser,
        unused,
        direct_send_ratio: directSendRatio,
        stale_or_overdue_count: staleCount,
        stale_source: staleSource
      },
      user_engagement: {
        user_messages_total: userMessages,
        assistant_messages_total: assistantMessages,
        user_messages_per_week: round(userMessages / spanWeeks),
        non_work_messages_est: nonWorkMessages,
        non_work_per_week_est: round(nonWorkMessages / spanWeeks)
      },
      delivery_trust: {
        issues_completed: issuesCompleted,
        issues_reopened_or_retried: issuesReopenedOrRetried,
        matter_redispatches: matterRedispatches,
        matter_reopened: matterReopened,
        owner_amendments: ownerAmendments,
        note: "口头纠正的假完成次数与漏报次数需结合周复核记录补充"
      },
      inbox_and_memory: {
        attention_by_status: attentionByStatus,
        memory_total_all: memoryTotalAll,
        memory_active: memoryActive,
        memory_imported_code_notes_all: memoryImportedAll,
        memory_imported_code_notes_active: memoryImportedActive,
        memory_personal_preferences: memoryPersonalPreferences,
        memory_by_source_type: memoryBySourceType
      },
      model_usage: {
        calls_total: callsTotal,
        calls_per_day: round(callsTotal / spanDays),
        input_tokens_total: inputTokensTotal,
        output_tokens_total: outputTokensTotal,
        total_tokens_per_day: Math.round((inputTokensTotal + outputTokensTotal) / spanDays),
        by_purpose: byPurpose,
        by_model: byModel
      },
      matters: {
        available: mattersAvailable,
        total: mattersTotal,
        by_status: mattersByStatus,
        events_by_outcome: eventsByOutcome
      }
    };
  } finally {
    db.close();
  }
}

function pct(value: number | null): string {
  return value === null ? "N/A" : `${(value * 100).toFixed(1)}%`;
}

function fmtDelta(before: number | null, after: number | null, isPercent = false): string {
  if (before === null || after === null) return "N/A";
  const diff = after - before;
  const sign = diff > 0 ? "+" : "";
  return isPercent ? `${sign}${(diff * 100).toFixed(1)}pp` : `${sign}${round(diff, 2)}`;
}

export function formatReport(current: MetricsSnapshot, baseline?: MetricsSnapshot): string {
  const lines: string[] = [
    `# 玄武 v0.4.0 指标快照 (${current.window.since.slice(0, 10)} ~ ${current.window.until.slice(0, 10)}, ${current.window.days} 天)`,
    `DB: ${current.db_path}`,
    ""
  ];
  if (baseline) {
    lines.push("## 与基线对比", "");
    lines.push("| 指标 | 基线 | 当前 | 变化 |");
    lines.push("|---|---:|---:|---:|");
    const rows: Array<[string, string, string, string]> = [
      ["日均推送数", String(baseline.pushes.per_day), String(current.pushes.per_day), fmtDelta(baseline.pushes.per_day, current.pushes.per_day)],
      ["推送中需动手占比", pct(baseline.pushes.action_required_ratio), pct(current.pushes.action_required_ratio), fmtDelta(baseline.pushes.action_required_ratio, current.pushes.action_required_ratio, true)],
      ["单推「做完了」次数", String(baseline.pushes.completion_only_pushes), String(current.pushes.completion_only_pushes), fmtDelta(baseline.pushes.completion_only_pushes, current.pushes.completion_only_pushes)],
      ["草稿不改直接发比例", pct(baseline.drafts.direct_send_ratio), pct(current.drafts.direct_send_ratio), fmtDelta(baseline.drafts.direct_send_ratio, current.drafts.direct_send_ratio, true)],
      ["过期草稿数", String(baseline.drafts.stale_or_overdue_count), String(current.drafts.stale_or_overdue_count), fmtDelta(baseline.drafts.stale_or_overdue_count, current.drafts.stale_or_overdue_count)],
      ["每周主动消息数", String(baseline.user_engagement.user_messages_per_week), String(current.user_engagement.user_messages_per_week), fmtDelta(baseline.user_engagement.user_messages_per_week, current.user_engagement.user_messages_per_week)],
      ["每周非工作消息(估算)", String(baseline.user_engagement.non_work_per_week_est), String(current.user_engagement.non_work_per_week_est), fmtDelta(baseline.user_engagement.non_work_per_week_est, current.user_engagement.non_work_per_week_est)],
      ["编码导入记忆(活跃)", String(baseline.inbox_and_memory.memory_imported_code_notes_active), String(current.inbox_and_memory.memory_imported_code_notes_active), fmtDelta(baseline.inbox_and_memory.memory_imported_code_notes_active, current.inbox_and_memory.memory_imported_code_notes_active)],
      ["日均 Token (观测)", String(baseline.model_usage.total_tokens_per_day), String(current.model_usage.total_tokens_per_day), fmtDelta(baseline.model_usage.total_tokens_per_day, current.model_usage.total_tokens_per_day)]
    ];
    for (const [label, b, c, d] of rows) lines.push(`| ${label} | ${b} | ${c} | ${d} |`);
    lines.push("");
  }

  lines.push("## 核心指标明细", "");
  lines.push(`- 推送：共 ${current.pushes.total} 条（日均 ${current.pushes.per_day} / 活跃日均 ${current.pushes.per_active_day}），需动手 ${current.pushes.action_required} 条（${pct(current.pushes.action_required_ratio)}），单推「做完了」 ${current.pushes.completion_only_pushes} 条`);
  lines.push(`  分类：${JSON.stringify(current.pushes.by_category)}`);
  lines.push(`- 草稿：直发 ${current.drafts.approved_as_is} / 改稿纠偏 ${current.drafts.edited_or_corrected} / 已自行处理 ${current.drafts.handled_by_user} / 未使用 ${current.drafts.unused}；直发率 ${pct(current.drafts.direct_send_ratio)}；过期数 ${current.drafts.stale_or_overdue_count}（口径：${current.drafts.stale_source}）`);
  lines.push(`- 主动活跃：小北发消息 ${current.user_engagement.user_messages_total} 条（周均 ${current.user_engagement.user_messages_per_week}），其中非工作估算 ${current.user_engagement.non_work_messages_est} 条（周均 ${current.user_engagement.non_work_per_week_est}）`);
  lines.push(`- 交付可信度：完成 issue ${current.delivery_trust.issues_completed}，多轮重试 issue ${current.delivery_trust.issues_reopened_or_retried}，Matter 补派 ${current.delivery_trust.matter_redispatches}，Matter 重开 ${current.delivery_trust.matter_reopened}，主人意图追加 ${current.delivery_trust.owner_amendments}`);
  lines.push(`- 收件箱与记忆：attention=${JSON.stringify(current.inbox_and_memory.attention_by_status)}；记忆总行 ${current.inbox_and_memory.memory_total_all} / 活跃 ${current.inbox_and_memory.memory_active}（编码导入 总 ${current.inbox_and_memory.memory_imported_code_notes_all} / 活跃 ${current.inbox_and_memory.memory_imported_code_notes_active}，全局偏好 ${current.inbox_and_memory.memory_personal_preferences}）`);
  lines.push(`- 模型观测：调用 ${current.model_usage.calls_total} 次（日均 ${current.model_usage.calls_per_day}），总 Token ${(current.model_usage.input_tokens_total + current.model_usage.output_tokens_total).toLocaleString()}（日均 ${current.model_usage.total_tokens_per_day.toLocaleString()}）`);
  if (current.matters.available) {
    lines.push(`- Matter 状态：共 ${current.matters.total}，状态=${JSON.stringify(current.matters.by_status)}，事件处理=${JSON.stringify(current.matters.events_by_outcome)}`);
  } else {
    lines.push("- Matter 状态：表尚未建（M1.1 上线前基线）");
  }
  return lines.join("\n");
}

function parseArgs(argv: string[]) {
  const args = {
    db: defaultHubDbPath(),
    since: undefined as string | undefined,
    until: undefined as string | undefined,
    days: 14,
    json: false,
    save: undefined as string | undefined,
    compare: undefined as string | undefined
  };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]!;
    if (arg === "--db") args.db = argv[++i]!;
    else if (arg === "--since") args.since = argv[++i]!;
    else if (arg === "--until") args.until = argv[++i]!;
    else if (arg === "--days") args.days = Number(argv[++i]!);
    else if (arg === "--json") args.json = true;
    else if (arg === "--save") args.save = argv[++i]!;
    else if (arg === "--compare") args.compare = argv[++i]!;
    else if (arg === "--help" || arg === "-h") {
      console.log("Usage: bun scripts/v04-metrics.ts [--db <path>] [--days <n>] [--since <iso>] [--until <iso>] [--json] [--save <file>] [--compare <baseline.json>]");
      process.exit(0);
    }
  }
  return args;
}

if (import.meta.main) {
  const args = parseArgs(process.argv.slice(2));
  const snapshot = collectMetrics({ dbPath: args.db, since: args.since, until: args.until, days: args.days });
  if (args.save) {
    mkdirSync(dirname(resolve(args.save)), { recursive: true });
    writeFileSync(resolve(args.save), JSON.stringify(snapshot, null, 2) + "\n", "utf8");
  }
  const baseline = args.compare ? JSON.parse(readFileSync(resolve(args.compare), "utf8")) as MetricsSnapshot : undefined;
  console.log(args.json ? JSON.stringify(baseline ? { baseline, current: snapshot } : snapshot, null, 2) : formatReport(snapshot, baseline));
}
