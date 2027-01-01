import { lstatSync, readdirSync, realpathSync } from "node:fs";
import { tmpdir } from "node:os";
import { isAbsolute, join, relative, sep } from "node:path";
import type { SourceEventLine } from "../../../pi/inbox/sourceEvent.ts";
import type { Clock } from "../../clock.ts";
import type { Action, Package, Worker } from "../../package.ts";
import { chatPackage, type Wait } from "../../packages/chat.ts";
import type { plugged } from "../../packages/plugged.ts";
import { CODE, CODE_LOOK, codeParams, RESEARCH } from "../../packages/workerAbout.ts";

type Link = ReturnType<typeof plugged>;
type Hooks = Parameters<Link["listen"]>[0];
const account = "offline:owner";
/** 考题自己写的调查结果。不返回就是不知道，那个活一直开着。只给只读的活用，改代码的永远没有假结果。 */
export type Investigate = (ask: { kind: "research" | "code_look"; task: string }) => { ok: boolean; text: string } | undefined;

function isolatedDirectory(dir: string) {
  const path = realpathSync(dir);
  const roots = new Set([realpathSync(tmpdir()), realpathSync("/tmp")]);
  if (!isAbsolute(dir) || !lstatSync(dir).isDirectory() || roots.has(path) || ![...roots].some(root => {
    const part = relative(root,path);
    return part && !isAbsolute(part) && part !== ".." && !part.startsWith(".." + sep);
  }) || readdirSync(path).length) throw Error("回放需要一个独立的空白临时目录");
  return path;
}

/**
 * 只让回放器提供已到达的事件。仅接收和核对元数据走正式聊天包。
 * 不能直接透传原 actions。即使 link 是假的，它们也会另起进程查账号或读钉钉文档。
 */
export function sealedChat(dir: string, clock: Clock, options: { investigate?: Investigate } = {}) {
  const root = isolatedDirectory(dir);
  const activity = { external: 0, jobs: 0, blocked: 0, simulated: 0 };
  const answers: (() => void)[] = [];
  const denied = "回放不能访问真实渠道或发送消息";
  let hooks: Hooks | undefined, finish: (() => void) | undefined;
  let flushNow: ((key?:string)=>void) | undefined;
  let closed = false;
  // 什么时候送、顺延还是取消，全由正式聊天包自己决定，这里只替它记着模拟时钟上的时间。
  const waiting = new Set<{ due: number; work: () => void }>();
  const wait: Wait = {
    now: () => clock.now(),
    set(work, ms) { const one = { due: clock.now() + ms, work }; waiting.add(one); return one; },
    clear(one) { waiting.delete(one as never); },
  };
  const next = () => [...waiting].sort((a, b) => a.due - b.due)[0];
  const block = async (): Promise<never> => { activity.blocked++; throw Error(denied); };
  const link = {
    source: {},
    listen(h: Hooks) {
      if (closed || hooks) throw Error("回放渠道已关闭或已被使用");
      hooks = h;
      h.up(account);
      return () => { hooks = undefined; };
    },
    history: block, send: block, media: block, person: block,
  } as unknown as Link;
  const raw = chatPackage({
    plugin: "dingtalk", name: "钉钉", clock, dir: root, home: root, work: join(root, "work"),
    settings: { on: true, set: {} }, link,
    // 合批的时长和规则用正式的，钟用模拟的。不能让模型耗时改变时间顺序。
    wait,
    onFlush(fn) { flushNow = fn; },
  });
  const original = raw.actions.find(action=>action.name==="dingtalk_send")!;
  // 白名单保留原地读取会话和生成卡片所需的回调。即使有人错误地批准，也永远不能发送。
  const preview: Action = {
    name: original.name, level: "send", confirmEach: true,
    params: original.params, description: original.description, preview: original.preview,
    mark: original.mark, answered: original.answered, show: original.show, about: original.about,
    words: original.words, refuse: original.refuse, replyTo: original.replyTo, replyContext: original.replyContext,
    async run() { activity.blocked++; return { ok: false, text: denied }; },
    async check() { activity.blocked++; return "unknown"; },
    async moved() { activity.blocked++; return denied; },
  };
  const worker = (name: "research"|"code"|"code_look", description: string, more: Partial<Worker> = {}): Worker => ({
    name, description, level: name === "code" ? "change" : "look", ...more,
    start(job) {
      if (closed || !hooks) throw Error("回放执行器未连接");
      activity.jobs++;
      let stopped = false;
      const answer = name === "code" ? undefined : options.investigate?.({ kind: name, task: job.task });
      if (answer) answers.push(() => { if (!stopped && !closed) { activity.simulated++; job.finish(answer.ok, answer.text); } });
      return { async stop() { stopped = true; return 0; } };
    },
  });
  function close() {
    if (closed) return;
    closed = true;
    finish?.();
    hooks = undefined; flushNow = undefined; finish = undefined; waiting.clear();
  }
  const packages: Package[] = [{
    id: raw.id, actions: [preview], open: raw.open, matterText: raw.matterText,
    matterAudience: raw.matterAudience, person: raw.person, now: raw.now,
    receive(give) {
      if (closed || finish) throw Error("回放渠道不能再次接入");
      finish = raw.receive!(give);
      return close;
    },
    close,
  }, {
    id: "offline-work", actions: [], workers: [
      worker("research", RESEARCH),
      // 回放没有接交付记录，不能接着原任务做，说明和参数里都不提。
      worker("code", CODE + "。", { params: codeParams("change", () => [], false), levelOf: args => args.then && args.then !== "none" ? "irreversible" : "change" }),
      worker("code_look", CODE_LOOK, { params: codeParams("look", () => [], false) }),
    ],
  }];
  return {
    packages, activity, close,
    /** 把写好的假结果交回去。没打开假调查时什么都不做。 */
    async deliver() { for (const give of answers.splice(0)) give(); await Promise.resolve(); },
    emit(line: SourceEventLine) {
      if (!hooks || closed) throw Error("回放渠道未连接");
      const at = Date.parse(line.occurred_at);
      if (!Number.isFinite(at) || at > clock.now()) throw Error("只允许注入已经到达的原件");
      hooks.event(line,account);
    },
    /** 下一批几点送，没有在等的就是 undefined。 */
    nextAt: () => next()?.due,
    /** 送出到点的一批。先把时钟拨到 nextAt。 */
    release() {
      const one = next();
      if (!one || one.due > clock.now()) throw Error("还没有到点的消息");
      waiting.delete(one); one.work();
    },
    flush(key?: string) {
      if (!hooks || closed || !flushNow) throw Error("回放渠道未连接");
      flushNow(key);
    },
  };
}
