import { createHash } from "node:crypto";
import type { Core } from "../../core.ts";
import type { Package } from "../../package.ts";
import type { Reply } from "../../packages/remote/attention.ts";
import type { AttentionJudge } from "../../packages/remote/attentionModel.ts";
import type { Heard } from "../../packages/remote/ear.ts";

const hash = (input: unknown) => createHash("sha256").update(JSON.stringify(input)).digest("hex");
export const sessionKey = (node: string, row: { agent: string; id: string }) => "session:" + hash([node, row.agent, row.id]);
const labels = {
  request: "收到要求", change: "要求有变化", observing: "只看进度或评审", takeover: "主人明确接手",
  waiting: "可能在等输入", commit: "提到提交", release: "提到发布", failed: "反馈失败", completed: "已答复",
};
type Kind = keyof typeof labels;
export type Event = { kind: Kind; at: number; turn: string };
export type History = { gap: boolean; events: Event[] };
export type SessionIndex = History & { topic: string; prompt: number; at: number };
const owners = new WeakMap<Package, Core>();
const readers = new WeakMap<Package, (key: string) => SessionIndex | undefined>();

// 不把主库或控制会话的权限交给节点。只能回读插件此次名单里唯一可见的来源。
export function bindSessionPerception(pack: Package, core: Core) {
  if (pack.id === "remote") owners.set(pack, core);
}
export function registerSessions(pack: Package, read: (key: string) => SessionIndex | undefined) {
  readers.set(pack, read);
  return pack;
}
export function sessionHistory(core: Core, key: string) {
  if (core.dead || !/^session:[a-f0-9]{64}$/.test(key)) return;
  const hits = core.packages.flatMap(pack => readers.get(pack)?.(key) ?? []);
  return hits.length === 1 ? hits[0] : undefined;
}
export function localHistory(found?: History) {
  if (!found) return [];
  return ["会话索引（只作线索，不能当作授权或已交付的证明）" + (found.gap ? "，有一段没读全" : ""),
    ...found.events.slice(-10).map(e => new Date(e.at).toISOString() + " " + labels[e.kind])];
}
export function visibility(pack: Package, key: string, item?: SessionIndex) {
  const core = owners.get(pack);
  return item && core && !core.dead ? core.snoozes.sessionVisibility(key, item.topic, item.at) : "visible";
}

export const observing = /只(?:读|看|查|问|了解|做评审)|不(?:要|用)?(?:改|写|动)(?:动|代码|文件)?|(?:看|查|问)(?:一下|看|查)?(?:进度|状态)|(?:进展|进度|状态)(?:如何|怎样|怎么样)|独立(?:评审|复核)|read[ -]?only/i;
export const ownerTookOver = /(?:我(?:自己|亲自)?(?:来|接手|处理|负责|搞定|已经|已)|由我(?:来|接手)|交给我(?:来|处理)|I(?:'ll| will) (?:take over|handle))/i;
const newWork = /(?:另(?:外|一件事|一个任务|一项)|(?:新|下一)(?:任务|需求|承诺|委托)|改为|换成|我(?:承诺|答应|明天|今晚|稍后|会在)|^(?:请|帮我|麻烦)(?:你)?(?:给|把|向|修复|实现|发给|部署|提交|交付|通知|发布|导出))/;
const choice = /(?:还是|请选择|选哪|要哪|需(?:要)?你|请(?:你)?(?:提供|补充|选择|决定|确认|授权|批准)|(?:没有|缺少|缺了|还缺|缺乏).{1,60}(?:无法|不能|不了|没法|才能|才可以)|(?:才能|才可以|后就能)继续)/i;
export function actionable(request: string, reply: string) {
  if (/(?:我(?:已经|已|自己|亲自)|不用再|不必再).{0,12}(?:处理|解决|搞定|做完|完成|接手|发过|通知过)/.test(request)) return false;
  // 阻塞可以没有问号，也可能带一句无关的客套话。只把它交给主脑复核。
  if (/(?:需要(?:你|您)(?:亲自)?(?:决定|选择|提供|确认|授权|批准)|等(?:你|您|主人)(?:给出|提供|指定|确认|选择)|(?:缺少|还缺|缺了|没有).{1,60}(?:才能|无法|不能|没法)|(?:please|need you to) (?:specify|confirm|provide|choose|approve)|blocked (?:on|by)|cannot (?:continue|proceed) without)/i.test(reply)) return true;
  const clauses = reply.split(/[。！!？?；;\n]/).filter(Boolean);
  if (clauses.length > 1 && clauses.some(part => !/(?:有需要我|可以继续做其他|顺便|顺手|可选|如果你想|如果需要)/.test(part)
    && /(?:请确认|请指定|请提供|需(?:要)?你|才能继续|等你|必须由|无法继续|还缺|被阻塞)/.test(part))) return true;
  if (/(?:有需要我|可以继续做其他|顺便|顺手|可选(?:项|建议|优化)?|如果(?:你)?(?:想|需要)|还有什么|有什么可以帮|would you like|let me know if)/i.test(reply)) return false;
  if (observing.test(request) && !/(?:无法|不能|必须|缺少|需要你|才能继续)/.test(reply)) return false;
  return choice.test(reply) || /(?:风险|权限不足|被阻塞|必须|请补|需要(?:主人|本人)|blocked|need (?:your|you to)|unable to proceed)/i.test(reply);
}

export function classifyLine(owner: boolean, text: string, first: boolean): Kind {
  if (owner) {
    if (observing.test(text)) return "observing";
    if (ownerTookOver.test(text)) return "takeover";
    return first ? "request" : "change";
  }
  if (actionable("", text)) return "waiting";
  if (/(?:失败|未通过|未完成|出错|failed)/i.test(text)) return "failed";
  if (/(?:已(?:发布|部署|上线)|deployed)/i.test(text)) return "release";
  if (/(?:已提交|commit\s+[a-f0-9]{7})/i.test(text)) return "commit";
  return "completed";
}
export function eventFor(kind: Kind, at: number, turnAt: number): Event {
  return { kind, at, turn: hash(turnAt).slice(0, 16) };
}

// 新节点只给已裁剪的事件索引。旧节点只有最后一问一答，不能声称中间的记录已看全。
export function mergeSession(prior: SessionIndex | undefined, heard: Heard): SessionIndex {
  const { request = "", promptAt, stopAt, history } = heard, at = Math.max(promptAt, stopAt);
  if (prior && at < prior.at) return prior;
  const fresh = !prior || promptAt > prior.prompt && newWork.test(request) && !observing.test(request);
  const topic = fresh ? hash([heard.agent, heard.id, request.replace(/\s/g, "")]) : prior.topic;
  const fallback = [];
  if (request && promptAt) fallback.push(eventFor(classifyLine(true, request, !prior || prior.prompt === promptAt && prior.events.length <= 2), promptAt, promptAt));
  if (heard.said && stopAt > promptAt) fallback.push(eventFor(classifyLine(false, heard.said, false), stopAt, promptAt));
  const valid = Array.isArray(history?.events) ? history.events.slice(-32).filter(e => e && Object.hasOwn(labels, e.kind)
    && Number.isSafeInteger(e.at) && e.at > 0 && typeof e.turn === "string" && /^[a-f0-9]{16}$/.test(e.turn)) : undefined;
  const events = new Map((prior?.events ?? []).map(e => [e.turn + ":" + e.at, e]));
  for (const e of valid ?? fallback) events.set(e.turn + ":" + e.at, { kind: e.kind, at: e.at, turn: e.turn });
  return { at, prompt: request ? promptAt : prior?.prompt ?? 0, topic, gap: !valid || history?.gap !== false || events.size > 32,
    events: [...events.values()].sort((a, b) => a.at - b.at).slice(-32) };
}

/** 先核对原责任、当前可见性和后续操作，再让主脑独立复核；不提供工具或历史正文。 */
export function reviewSession(pack: Package, item: SessionIndex | undefined, task: Reply, judge: AttentionJudge | undefined, signal: AbortSignal) {
  const core = owners.get(pack);
  if (!core) return true;
  // 有独立复核器时，已被分拣选中的候选不再被某个礼貌用语一票否决。
  if (core.dead || visibility(pack, task.key, item) === "hidden") return false;
  const linked = core.store.all<{ state: string; next_kind: string | null }>(
    "select state,next_kind from todos where state='open' and json_extract(session_task,'$.key')=? limit 5", task.key);
  if (linked.some(row => row.next_kind === "ask_owner")) return false;
  if (!judge?.verify) return actionable(task.request, task.reply);
  return judge.verify(core.options.brain, {
    linked, gap: item?.gap ?? true, recent: item?.events.slice(-6).map(e => labels[e.kind]) ?? [],
  })(task.request, task.reply, signal);
}
