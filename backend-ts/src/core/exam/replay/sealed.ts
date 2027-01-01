import { lstatSync, readdirSync, realpathSync } from "node:fs";
import { tmpdir } from "node:os";
import { isAbsolute, join, relative, sep } from "node:path";
import type { SourceEventLine } from "../../../pi/inbox/sourceEvent.ts";
import type { Clock } from "../../clock.ts";
import type { Action, Package, Worker } from "../../package.ts";
import { chatPackage } from "../../packages/chat.ts";
import type { plugged } from "../../packages/plugged.ts";

type Link = ReturnType<typeof plugged>;
type Hooks = Parameters<Link["listen"]>[0];
const account = "offline:owner";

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
export function sealedChat(dir: string, clock: Clock) {
  const root = isolatedDirectory(dir);
  const activity = { external: 0, jobs: 0, blocked: 0 };
  const denied = "回放不能访问真实渠道或发送消息";
  let hooks: Hooks | undefined, finish: (() => void) | undefined;
  let flushNow: ((key?:string)=>void) | undefined;
  let closed = false;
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
    // 合批由外层模拟时钟显式驱动。不能让模型耗时改变时间顺序。
    quiet: [0x7fffffff, 0x7fffffff],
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
  const worker = (name: "research"|"code", description: string): Worker => ({
    name, description, level: name === "research" ? "look" : "change",
    start() {
      if (closed || !hooks) throw Error("回放执行器未连接");
      activity.jobs++;
      return { async stop() { return 0; } };
    },
  });
  function close() {
    if (closed) return;
    closed = true;
    finish?.();
    hooks = undefined; flushNow = undefined; finish = undefined;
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
      worker("research", "派一个子 agent 去查证，查完交回摘要。"),
      worker("code", "派一个代码 agent 去改代码、跑测试或办理工程交付。"),
    ],
  }];
  return {
    packages, activity, close,
    emit(line: SourceEventLine) {
      if (!hooks || closed) throw Error("回放渠道未连接");
      const at = Date.parse(line.occurred_at);
      if (!Number.isFinite(at) || at > clock.now()) throw Error("只允许注入已经到达的原件");
      hooks.event(line,account);
    },
    flush(key?: string) {
      if (!hooks || closed || !flushNow) throw Error("回放渠道未连接");
      flushNow(key);
    },
  };
}
