import type { Core } from "../../core.ts";
import { subjectsOf } from "../../subjects.ts";

/** 对外只给这几类。原话、报错原文、编号和参数一概不出回放目录。 */
export const REASONS = ["bad_arguments", "unavailable", "source", "stale", "authority", "precondition", "limit", "refused_unknown", "execution", "unknown"] as const;
export type Reason = typeof REASONS[number];

// 按程序自己写的拒绝话术归类，从窄到宽。归不进去的如实算认不出，不硬塞。
const refusals: [Reason, RegExp][] = [
  ["authority", /^只有(?:主人|本人)/],
  ["precondition", /^(?:还没有卡|这次的活只是查证|交付尚未核实|需要先核实|要说时先|汇报前先|先看完|先定接下来|还没有提问)/],
  ["stale", /版本已|已变化|有变化|变了|已失效|已撤回|第 \d+ 版|重新核对|新情况|已经处理过|已经停了|已停|有新的要求/],
  ["source", /^(?:E\d|T\d+ 没改)|原件|来信|原请求|原话|责任|当事人|会话不匹配|对不上|关联|关系/],
  ["authority", /主人|授权|批准|权限|不让|禁止/],
  ["bad_arguments", /要写|要填|必填|请指明|请指定|看不懂|已经过去|写成|去掉|不能同时|参数/],
];

export function failureReason(text: string | null | undefined): Reason {
  const said = text?.trim();
  if (!said) return "unknown";
  if (/^Validation failed for tool/.test(said)) return "bad_arguments";
  if (/^Tool .{1,80} not found/.test(said)) return "unavailable";
  if (/用工具的次数到上限/.test(said)) return "limit";
  if (!said.startsWith("没做：")) return "execution";
  const why = said.slice("没做：".length);
  return refusals.find(([, match]) => match.test(why))?.[0] ?? "refused_unknown";
}

export function failures(core: Core) {
  const counts = new Map<Reason, number>();
  for (const { result } of core.store.all<{ result: string | null }>("select r.result from journal j join tool_results r on j.id=r.call_id where j.kind='call' and r.status='failed'")) {
    const reason = failureReason(result);
    counts.set(reason, (counts.get(reason) ?? 0) + 1);
  }
  return [...counts].map(([reason, n]) => ({ reason, n })).sort((a, b) => b.n - a.n || a.reason.localeCompare(b.reason));
}

/** 写进对话的主动消息不等于主人眼前有事。等他定的、草稿、留着的和重复的分开数。 */
export function attention(core: Core) {
  const count = (from: string) => Number(core.store.get(`select count(*) n from ${from}`)?.n);
  return {
    messages: count("conversation where how='proactive' and held=0"),
    held: count("conversation where how='proactive' and held=1"),
    /** 只是字面相同的行数。不同原件碰巧同一句也算在内，不能当成重复打扰的证据。 */
    sameWordingRows: Number(core.store.get("select count(*)-count(distinct text) n from conversation where how='proactive'")?.n),
    suppressed: count("journal j join tool_results r on r.call_id=j.id where j.kind='call' and j.status in ('tell_owner','ask_owner') and r.status='skipped'"),
    questions: count("journal where kind='mark' and text like 'owner-question:%'"),
    /** 主人待定的总数，照页面上的口径，等点头的卡也在里面。不能再和 openCards 相加。 */
    openDecisions: subjectsOf(core).counts.waiting,
    openCards: count("grants where state='card'"),
    staleDrafts: count("matter_outbox where state in ('stale','recheck')"),
  };
}
