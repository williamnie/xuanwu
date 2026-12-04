/**
 * ADR-XW-0103 §5：先例的读取与统计。数数由程序做，模型只看结果。
 * 叶子模块：只依赖数据库。写入在 handlingCaseSettle.ts。
 */
import type { RunnerDatabase } from "../../db/database.ts";

/** 对方发来的是什么；不描述该怎么办。 */
export const MESSAGE_KINDS = ["deliver", "confirm", "problem", "request", "question", "inform", "schedule", "chitchat"] as const;
export type MessageKind = typeof MESSAGE_KINDS[number];
export type MessageFeatures = { branches: string[]; commits: string[]; file: boolean; link: boolean };

export type HandlingCase = {
  id: number; decision_id: number; inbox_chat_id: number; person_key: string; project_id: string;
  message_kind: MessageKind; features: MessageFeatures; event_ids: number[]; excerpt: string; action_label: string;
  outcome_source: string; certainty: "observed" | "inferred"; occurred_at: string;
};

export type Precedents = {
  scope: "person_project" | "person" | "chat";
  message_kind: MessageKind;
  total: number;
  /** 按加权次数从多到少 */
  actions: Array<{ label: string; count: number; weight: number }>;
  /** 稳定时，惯常的做法；否则为空串 */
  stable_action: string;
  /** 由近到远 */
  examples: HandlingCase[];
};

export const PRECEDENT_WINDOW_DAYS = 60;
export const PRECEDENT_MAX_CASES = 10;
export const PRECEDENT_MIN_CASES = 3;
export const PRECEDENT_STABLE_SHARE = 0.8;

const BRANCH = /\b(?:codex|claude|feature|feat|fix|hotfix|bugfix|release|chore)\/[\w.-]+/gi;
/** 提交号：7～40 位十六进制，且同时有数字和字母（纯数字多半是单号，纯字母是单词）。 */
const COMMIT = /\b(?=[0-9a-f]*\d)(?=[0-9a-f]*[a-f])[0-9a-f]{7,40}\b/gi;

export function messageFeatures(text: string): MessageFeatures {
  // 会话 id、订单号是带横线的长串，去掉再找提交号。
  const plain = text.replace(/\b[\w]+(?:-[0-9a-f]{4,}){3,}\b/gi, " ").replace(/https?:\/\/\S+/g, " ");
  return {
    branches: [...new Set(text.match(BRANCH) ?? [])],
    commits: [...new Set((plain.replace(BRANCH, " ").match(COMMIT) ?? []).map((item) => item.toLowerCase()))],
    file: /^\[文件\]|\[文件夹\]/m.test(text),
    link: /https?:\/\//.test(text)
  };
}

/** 长文里的分支名、提交号多半只是提到（接口说明、排查报告）；说了推送才算交付。 */
const SHORT_DELIVERY = 160;
const PUSHED = /推送|推了|推到|推上|推过|已推|刚推|\bpush(?:ed)?\b/i;

/** 调模型之前的粗分：只认程序拿得准的「交付成果」，其余返回 null（不给先例，好过给错）。 */
export function quickMessageKind(text: string): MessageKind | null {
  const features = messageFeatures(text);
  if (text.length > SHORT_DELIVERY && !PUSHED.test(text)) return null;
  return features.branches.length > 0 || (features.commits.length > 0 && /推送|提交|分支|commit|branch|push/i.test(text)) ? "deliver" : null;
}

/** 同一人 + 同类 + 同项目；不够再放宽到同一人 + 同类，再到同会话 + 同类。不跨人借用（群里除外的会话范围只用于没有发送人的来源）。 */
export function findPrecedents(db: RunnerDatabase, input: {
  chatId: number; personKey: string; kind: MessageKind; projectId?: string; now: Date;
}): Precedents | null {
  const scopes: Array<[Precedents["scope"], string, Array<string | number>]> = [];
  if (input.personKey && input.projectId) scopes.push(["person_project", "person_key=? and project_id=?", [input.personKey, input.projectId]]);
  if (input.personKey) scopes.push(["person", "person_key=?", [input.personKey]]);
  else scopes.push(["chat", "inbox_chat_id=? and person_key=''", [input.chatId]]);
  let best: Precedents | null = null;
  for (const [scope, where, args] of scopes) {
    const found = summarize(scope, input.kind, listCases(db, where, args, input.kind, input.now));
    if (found && (!best || found.total > best.total)) best = found;
    if (found && found.total >= PRECEDENT_MIN_CASES) return found;
  }
  return best;
}

function listCases(db: RunnerDatabase, where: string, args: Array<string | number>, kind: MessageKind, now: Date): HandlingCase[] {
  const since = new Date(now.getTime() - PRECEDENT_WINDOW_DAYS * 86_400_000).toISOString();
  return db.sqlite.query<Record<string, unknown>, Array<string | number>>(
    `select * from handling_cases where ${where} and message_kind=? and state='settled' and excluded=0 and action_label<>''
       and julianday(occurred_at)>=julianday(?) and julianday(occurred_at)<=julianday(?)
     order by julianday(occurred_at) desc, id desc limit ${PRECEDENT_MAX_CASES}`
  ).all(...args, kind, since, now.toISOString()).map(mapCase);
}

export function summarize(scope: Precedents["scope"], kind: MessageKind, cases: HandlingCase[]): Precedents | null {
  if (cases.length === 0) return null;
  const byLabel = new Map<string, { label: string; count: number; weight: number }>();
  for (const item of cases) {
    const entry = byLabel.get(item.action_label) ?? { label: item.action_label, count: 0, weight: 0 };
    entry.count++;
    entry.weight += item.certainty === "observed" ? 1 : 0.5;
    byLabel.set(item.action_label, entry);
  }
  const actions = [...byLabel.values()].sort((a, b) => b.weight - a.weight || b.count - a.count || a.label.localeCompare(b.label));
  const total = actions.reduce((sum, item) => sum + item.weight, 0);
  const top = actions[0]!;
  // 最近两次都换了做法，说明习惯变了，旧的多数不再算数。
  const changed = cases.length >= 2 && cases.slice(0, 2).every((item) => item.action_label !== top.label);
  const stable = top.count >= PRECEDENT_MIN_CASES && top.weight / total >= PRECEDENT_STABLE_SHARE && !changed;
  return { scope, message_kind: kind, total: cases.length, actions, stable_action: stable ? top.label : "", examples: cases.slice(0, 3) };
}

function mapCase(row: Record<string, unknown>): HandlingCase {
  return {
    id: Number(row.id), decision_id: Number(row.decision_id), inbox_chat_id: Number(row.inbox_chat_id),
    person_key: String(row.person_key), project_id: String(row.project_id), message_kind: String(row.message_kind) as MessageKind,
    features: JSON.parse(String(row.features_json)) as MessageFeatures, event_ids: JSON.parse(String(row.event_ids_json)) as number[],
    excerpt: String(row.excerpt), action_label: String(row.action_label), outcome_source: String(row.outcome_source),
    certainty: row.certainty === "observed" ? "observed" : "inferred", occurred_at: String(row.occurred_at)
  };
}
