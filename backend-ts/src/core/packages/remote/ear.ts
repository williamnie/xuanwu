import type { History } from "../../perception/sessions/bridge.ts";
import { agyImage } from "../agySession.ts";
import { existsSync, lstatSync, readFileSync, readdirSync, realpathSync, statSync } from "node:fs";
import { hostname } from "node:os";
import { basename, dirname, isAbsolute, join, resolve } from "node:path";
import type { ContinuationApprovalAnswer, ContinuationCapability, ContinuationInput, ContinuationUpdate, SessionContinuationExecutor, SessionTarget } from "../../../app/sessionContinuationTypes.ts";
import type { ReplySettings } from "../../../app/sessionReplySettings.ts";
import { redactSensitiveText } from "../../../util/redact.ts";
import { embeddedImage, withoutMemoryCitation } from "../../../app/sessionPresentation.ts";
import { excerpt, replyTail } from "./attentionText.ts";
import { type DailySession, type SessionsOptions, openSessions } from "../sessions.ts";
import type { DirectAgent, DirectResult, DirectSession, DirectStart, openDirectNode } from "./directNode.ts";
import type { CreatedFileEvidence } from "../../followup/takeovers.ts";

/** 主人自己开的一个会话，现在什么样。 */
export interface Heard { history?: History; agent: string; id: string; cwd: string; project: string; branch: string; host: string; title: string; /** 旧节点没有本轮要求。 */ request?: string; said: string; promptAt: number; stopAt: number; ended: boolean; busy?: boolean }
export interface Exchange { user?: string; assistant?: string; at: number; previews?: string[] }
export interface CommitEvidence { root: string; branch: string; before: string; oid: string; at: number }
/** 往会话里送话的那一层，用的是老玄武测过的。 */
export type Mouth = Required<Pick<SessionContinuationExecutor, "inspect" | "send" | "status" | "approve">>;
type ReadRequest = { do: "read"; agent: string; id: string; withImages?: boolean; withReplies?: boolean };
export type Ask = { do: "daily"; bounds: number[] } | { do: "list" } | ReadRequest | { do: "commitEvidence" | "createdFileEvidence"; agent: string; id: string } | { do: "inspect"; target: SessionTarget; composer?: boolean } | { do: "send"; input: ContinuationInput; expectedPromptAt?: number } | { do: "status"; message_id: string; preview?: string } | { do: "approve"; answer: ContinuationApprovalAnswer }
  | { do: "directAgents" } | { do: "directStart"; input: DirectStart } | { do: "directResult"; message_id: string };
export type Answer = DailySession[] | Heard[] | Exchange[] | CommitEvidence[] | CreatedFileEvidence[] | ContinuationCapability | ContinuationUpdate | { agents: DirectAgent[]; codexSettings?: true } | DirectResult | null;

const DAYS = 7, MOST = 50, TURNS = 30, REPLY_LENGTH = 16_000;

// 工作台把原来 30 轮的回复额度合起来用，长答复也能从头读。超出时优先保留最近的消息。
function recentReplies(turns: Exchange[][]): Exchange[] {
  const rows = turns.slice(-TURNS).flat();
  let left = TURNS * REPLY_LENGTH;
  for (let i = rows.length - 1; i >= 0; i--) {
    const row = rows[i], text = row.assistant;
    if (!text) continue;
    if (text.length > left) {
      row.assistant = "（更早的内容已省略）" + (left ? "\n\n" + text.slice(-left) : "");
      return rows.slice(i);
    }
    left -= text.length;
  }
  return rows;
}

const OID = /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/;
export function isCommitEvidence(value: unknown): value is CommitEvidence {
  const row = value as Partial<CommitEvidence> | undefined;
  return !!row && typeof row.root === "string" && isAbsolute(row.root) && typeof row.branch === "string" &&
    /^refs\/heads\/.+/.test(row.branch) && typeof row.oid === "string" && OID.test(row.oid) &&
    typeof row.before === "string" && OID.test(row.before) && typeof row.at === "number" && Number.isSafeInteger(row.at) && row.at > 0;
}
export function isCreatedFileEvidence(value: unknown): value is CreatedFileEvidence {
  const row = value as Partial<CreatedFileEvidence> | undefined;
  return !!row && typeof row.root === "string" && isAbsolute(row.root) && typeof row.head === "string" && OID.test(row.head) &&
    (row.base === undefined || typeof row.base === "string" && OID.test(row.base)) &&
    typeof row.digest === "string" && /^[a-f0-9]{64}$/.test(row.digest) && typeof row.path === "string" && row.path.length <= 2048 &&
    !isAbsolute(row.path) && !/[\x00-\x1f\x7f]/.test(row.path) && row.path.split("/").every(one => one && !one.startsWith(".")) &&
    typeof row.at === "number" && Number.isSafeInteger(row.at) && row.at > 0;
}

/** 会话在哪个项目、哪个分支。直接看 .git，不跑命令。 */
function place(cwd: string): { project: string; branch: string } {
  for (let at = cwd; ; at = dirname(at)) {
    const git = join(at, ".git");
    if (existsSync(git)) {
      try {
        const inside = statSync(git).isDirectory() ? git : resolve(at, readFileSync(git, "utf8").replace(/^gitdir:\s*/, "").trim());
        return { project: basename(at), branch: /^ref: refs\/heads\/(.+)$/m.exec(readFileSync(join(inside, "HEAD"), "utf8"))?.[1] ?? "" };
      } catch { return { project: basename(at), branch: "" }; }
    }
    if (dirname(at) === at) return { project: basename(cwd), branch: "" };
  }
}

/** 每台电脑上一份：看主人自己开的会话，替他把话送进去。遥控插件在玄武那台，隔着连接来问。 */
export function openEar(options: SessionsOptions & { mouth?(): Mouth | undefined; direct?: ReturnType<typeof openDirectNode> }) {
  const sessions = openSessions(options), host = hostname(), direct = options.direct;
  /** 对话文件没变就不重读。 */
  const known = new Map<string, { version: string; own: boolean; said: string; request: string; at: number }>();
  /** 主人自己聊的，和它最后说了什么。程序起的、没他说过话的不算。 */
  function look(one: DirectSession) {
    const key = one.agent + ":" + one.id;
    const stat = one.file && statSync(one.file), before = known.get(key);
    const version = stat ? `${one.file}:${one.cwd}:${stat.ino}:${stat.size}:${stat.mtimeMs}:${stat.ctimeMs}` : "";
    if (before?.version === version) return before;
    const own = !!stat && stat.size > 0 && (!!one.direct || sessions.byOwner(one));
    const tail = own ? sessions.said(one, "tail") : [];
    const last = tail.at(-1), reply = last?.owner ? undefined : last;
    const request = excerpt(tail.findLast(row => row.owner)?.text ?? "", 800);
    const result = { version, own, request, said: withoutMemoryCitation(reply?.text ?? ""), at: last?.at ?? 0 };
    known.set(key, result);
    return result;
  }
  function mine(days = DAYS): DirectSession[] {
    const hooks = sessions.recent(days);
    const rows: DirectSession[] = direct ? direct.merge(hooks, sessions.fileOf, days) : hooks;
    return rows.filter(one => { try { return !!one.direct || look(one).own; } catch { return false; } });
  }
  const find = (agent: string, id: string) => mine().find(one => one.agent === agent && one.id === id);
  const creating = (one: DirectSession) => !!one.direct && one.direct.promptAt > one.direct.stopAt;
  const heard = (one: DirectSession): Heard => {
    const fallback = one.direct && direct?.fallback(one.direct).at(-1);
    const logged = look(one);
    const useFallback = fallback && (fallback.at > logged.at || !logged.said && fallback.at === logged.at);
    const said = useFallback ? fallback.assistant ?? "" : logged.at && logged.at < one.promptAt ? "" : logged.said;
    const request = useFallback ? excerpt(fallback.user ?? "", 800) : logged.request;
    const history = one.direct ? undefined : sessions.observe(one);
    return { agent: one.agent, id: one.id, cwd: one.cwd, ...place(one.cwd), host, ...(history && { history }),
      title: one.direct && !one.file ? one.direct.title : sessions.title(one), said: replyTail(said),
      ...(request && said && one.stopAt > one.promptAt ? { request } : {}),
      promptAt: one.promptAt, stopAt: one.stopAt, ended: one.endAt > Math.max(one.promptAt, one.stopAt), busy: creating(one) || sessions.busy(one) };
  };
  /** Codex 忙不忙，送话那一层自己看得准。Claude、agy 开在普通终端里的它看不见，靠 hook 记的。 */
  const busy = (one: DirectSession) => creating(one) || one.agent !== "codex" && sessions.busy(one);
  function read({ agent, id, withImages, withReplies }: ReadRequest): Exchange[] | null {
    const one = find(agent, id);
    if (!one) return null;
    // 按主人提问的轮数取最近记录，不能让一轮里的多条进展挤掉前面的提问。
    const turns: Exchange[][] = [];
    for (const row of sessions.said(one, "all", withImages)) {
      const turn = turns.at(-1), last = turn?.at(-1);
      const text = redactSensitiveText(row.owner ? row.text : withoutMemoryCitation(row.text));
      if (row.owner) {
        if (last && !last.assistant) last.user = `${last.user ?? ""}\n${text}`.trim().slice(0, 4000);
        else turns.push([{ user: text.slice(0, 4000), at: row.at }]);
        if (row.previews) (turns.at(-1)![0].previews ??= []).push(...row.previews);
      } else if (text) {
        const reply = { assistant: withReplies ? text : text.slice(-REPLY_LENGTH), at: row.at };
        if (!turn || !last) turns.push([reply]);
        else if (withReplies && last.assistant) turn.push(reply);
        else Object.assign(last, reply);
      }
    }
    // 工作台会定时刷新。预览总共最多带 1 MiB，优先最近的图片，绝不按文字里的路径取文件；agy 的只从那段会话自己的上传目录里取。
    const recent = recentReplies(turns);
    let room = 1024 * 1024;
    for (const turn of recent.toReversed()) {
      if (!turn.previews) continue;
      turn.previews = turn.previews.slice(0, 10).map(from => {
        const src = agent === "antigravity" ? agyImage(one.file!, from, room) : from;
        if (src.length > room || !embeddedImage(src)) return "";
        room -= src.length;
        return src;
      });
    }
    return one.direct && direct ? direct.fill(one.direct, recent) : recent;
  }
  type Proof = { v: number; agent: string; sessionId: string; cwd: string; root: string; at: number };
  function proofs<T extends Proof>(agent: string, id: string, kind: "commit" | "newfile"): T[] {
    const one = find(agent, id);
    if (!one || !["codex", "claude"].includes(agent) || !/^[\w.:-]{1,200}$/.test(id)) return [];
    const dir = join(options.home, ".xuanwu/agent-hooks"), prefix = `${kind}-${agent}-${id}-`;
    const path = realpathSync(one.cwd);
    if (!existsSync(dir)) return [];
    return readdirSync(dir).filter(name => name.startsWith(prefix) && name.endsWith(".json") && OID.test(name.slice(prefix.length, -5)))
      .flatMap(name => {
        try {
          const file = join(dir, name), info = lstatSync(file);
          if (!info.isFile() || info.size > 4096 || info.mode & 0o077) return [];
          const record = JSON.parse(readFileSync(file, "utf8")) as T;
          if (record.v !== 1 || record.agent !== agent || record.sessionId !== id || record.cwd !== path || !isAbsolute(record.root)
            || !Number.isSafeInteger(record.at) || record.at <= 0) return [];
          if (kind === "commit" && (record as Partial<CommitEvidence>).oid !== name.slice(prefix.length, -5)) return [];
          return [record];
        } catch { return []; }
      }).sort((a, b) => b.at - a.at).slice(0, 128);
  }
  const commits = (agent: string, id: string): CommitEvidence[] => proofs<Proof & CommitEvidence>(agent, id, "commit").flatMap(record =>
    isCommitEvidence(record)
      ? [{ oid: record.oid, before: record.before, root: record.root, branch: record.branch, at: record.at }] : []);
  const created = (agent: string, id: string): CreatedFileEvidence[] => proofs<Proof & CreatedFileEvidence>(agent, id, "newfile").flatMap(record =>
    isCreatedFileEvidence(record)
      ? [{ root: record.root, path: record.path, head: record.head, digest: record.digest, at: record.at, ...(record.base ? { base: record.base } : {}) }] : []);
  function target({ agent, session_id, cwd }: SessionTarget): { one: DirectSession; mouth: Mouth } {
    const one = find(agent, session_id), mouth = options.mouth?.();
    if (!one || one.cwd !== cwd) throw new Error("没有这个会话，或者这个项目不让看");
    if (!mouth) throw new Error("这台电脑上现在送不了话");
    return { one, mouth };
  }
  const initial = ({ model, effort, speed }: ReplySettings): ReplySettings => ({
    ...(model && { model }), ...(effort && { effort }), ...(speed && { speed }),
  });
  const BUSY = "它还在干活，等它停下";
  return {
    nativeChat({ agent, session_id, cwd }: SessionTarget): ReplySettings | undefined {
      const row = direct && find(agent, session_id)?.direct;
      if (row && row.cwd === cwd) return initial(row);
    },
    /** 送话那一层要的：这个目录是不是主人自己的会话开着的那个。 */
    allowed(path: string): Promise<string> {
      if (!isAbsolute(path) || !mine().some(one => one.cwd === path || one.cwd.startsWith(`${path}/`))) return Promise.reject(new Error("这个目录里没有主人自己的会话"));
      return Promise.resolve(realpathSync(path));
    },
    async ask(ask: Ask): Promise<Answer> {
      if (ask.do === "directAgents") return { agents: await direct?.agents() ?? [], codexSettings: true };
      if (ask.do === "directStart" || ask.do === "directResult") {
        const row = ask.do === "directStart" ? await direct?.start(ask.input) : direct?.get(ask.message_id);
        const one = row?.id && find(row.agent, row.id);
        if (row && one && one.direct === row) return { heard: heard(one), update: row.update };
        if (ask.do === "directStart") throw new Error("现在无法确认原电脑上的新会话");
        return null;
      }
      if (ask.do === "daily") return sessions.daily(ask.bounds);
      if (ask.do === "list") return mine().slice(0, MOST).map(heard);
      if (ask.do === "read") return read(ask);
      if (ask.do === "commitEvidence") return commits(ask.agent, ask.id);
      if (ask.do === "createdFileEvidence") return created(ask.agent, ask.id);
      if (ask.do === "inspect") {
        const { one, mouth } = target(ask.target);
        const can = busy(one) ? { can_reply: true, busy: true, reason: BUSY } : await mouth.inspect(ask.target, ask.composer);
        return ask.composer && one.direct && one.agent === "codex" ? { ...can, directSettings: initial(one.direct) } : can;
      }
      if (ask.do === "send") {
        if (direct?.reserved(ask.input.message_id)) throw new Error("这次请求的编号已经用过");
        const { one, mouth } = target(ask.input);
        if (ask.expectedPromptAt !== undefined && (one.promptAt !== ask.expectedPromptAt || one.endAt > Math.max(one.promptAt, one.stopAt))) {
          return { message_id: ask.input.message_id, status: "failed", reason: "原会话已经变了，这句没送" };
        }
        if (busy(one)) return { message_id: ask.input.message_id, status: "sending", reason: BUSY };
        return one.direct && direct ? await direct.send(one.direct, mouth, ask.input) : await mouth.send(ask.input, () => undefined);
      }
      const mouth = options.mouth?.();
      if (!mouth) throw new Error("这台电脑上现在送不了话");
      if (ask.do === "status") {
        const update = direct?.status(ask.message_id) ?? await mouth.status(ask.message_id);
        return ask.preview && direct && update ? direct.preview(ask.preview, update) : update;
      }
      if (ask.do === "approve") {
        if (direct?.get(ask.answer.message_id)) await direct.approve(ask.answer);
        else await mouth.approve(ask.answer);
      }
      return null;
    },
  };
}
