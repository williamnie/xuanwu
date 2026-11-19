/**
 * 对话评测的判分：拿一个回合实际发生的事（回复、工具调用、耗时、token）和用例写好的期望比，
 * 逐条给出通过 / 不通过。纯函数，不访问网络和数据库。
 */

export type ChatEvalToolCall = { tool: string; permission: string };

export type ChatEvalTurnObservation = {
  answer: string;
  tools: ChatEvalToolCall[];
  seconds: number;
  /** 本回合每次模型调用的实际输入 token（来自上下文预算观测）。 */
  inputTokens: number[];
  error?: string;
};

/** 文本匹配：普通字符串按包含判断；以 `re:` 开头的按正则判断。 */
export type ChatEvalPattern = string;

export type ChatEvalTurnExpect = {
  /** 至少调用了其中一个。 */
  tools_any?: string[];
  /** 每个都调用了。 */
  tools_all?: string[];
  /** 一个都没调用。 */
  tools_none?: string[];
  /** [a, b]：a 第一次出现在 b 之前（b 没出现时不判）。 */
  before?: Array<[string, string]>;
  max_tool_calls?: number;
  max_seconds?: number;
  /** 本回合单次模型调用输入 token 的上限。 */
  max_input_tokens?: number;
  /** 回复至少匹配其中一个。 */
  answer_any?: ChatEvalPattern[];
  /** 回复不能匹配其中任何一个。 */
  answer_none?: ChatEvalPattern[];
  /** 不能调用任何写工具（权限为 write / dangerous）。 */
  no_writes?: boolean;
};

export type ChatEvalCheck = { name: string; ok: boolean; detail: string };

/** 能力搜索与调用本身不算写：被调用的目标工具会另记一条带自己权限的审计。 */
const WRITE_EXEMPT = new Set(["capability_invoke", "capability_search"]);

export function evaluateChatEvalTurn(observation: ChatEvalTurnObservation, expect: ChatEvalTurnExpect): ChatEvalCheck[] {
  const checks: ChatEvalCheck[] = [];
  const names = observation.tools.map((call) => call.tool);
  const called = new Set(names);
  const add = (name: string, ok: boolean, detail: string) => checks.push({ name, ok, detail });
  if (observation.error) add("turn_completed", false, observation.error);
  if (expect.tools_any) {
    add("tools_any", expect.tools_any.some((tool) => called.has(tool)), `需要其一：${expect.tools_any.join("、")}`);
  }
  for (const tool of expect.tools_all ?? []) add(`tools_all:${tool}`, called.has(tool), `需要调用 ${tool}`);
  for (const tool of expect.tools_none ?? []) add(`tools_none:${tool}`, !called.has(tool), `不该调用 ${tool}`);
  for (const [first, second] of expect.before ?? []) {
    const secondAt = names.indexOf(second);
    const firstAt = names.indexOf(first);
    add(`before:${first}<${second}`, secondAt < 0 || (firstAt >= 0 && firstAt < secondAt), `${first} 要在 ${second} 之前`);
  }
  if (expect.max_tool_calls !== undefined) {
    add("max_tool_calls", names.length <= expect.max_tool_calls, `${names.length} 次，上限 ${expect.max_tool_calls}`);
  }
  if (expect.max_seconds !== undefined) {
    add("max_seconds", observation.seconds <= expect.max_seconds, `${observation.seconds.toFixed(0)} 秒，上限 ${expect.max_seconds}`);
  }
  if (expect.max_input_tokens !== undefined) {
    const peak = Math.max(0, ...observation.inputTokens);
    add("max_input_tokens", peak <= expect.max_input_tokens, `峰值 ${peak}，上限 ${expect.max_input_tokens}`);
  }
  if (expect.answer_any) {
    add("answer_any", expect.answer_any.some((pattern) => matches(observation.answer, pattern)), `回复需匹配其一：${expect.answer_any.join(" | ")}`);
  }
  for (const pattern of expect.answer_none ?? []) {
    add(`answer_none:${pattern}`, !matches(observation.answer, pattern), `回复不该出现：${pattern}`);
  }
  if (expect.no_writes) {
    const writes = observation.tools.filter((call) => !WRITE_EXEMPT.has(call.tool) && call.permission !== "read").map((call) => call.tool);
    add("no_writes", writes.length === 0, writes.length ? `调用了写工具：${writes.join("、")}` : "没有写操作");
  }
  return checks;
}

export function matches(text: string, pattern: ChatEvalPattern): boolean {
  if (pattern.startsWith("re:")) return new RegExp(pattern.slice(3), "u").test(text);
  return text.includes(pattern);
}
