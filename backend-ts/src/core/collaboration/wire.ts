import type { ReviewLink } from "../packages/delivery/reviewTypes.ts";
import { isChangeQuery } from "../packages/node/deliveryChangeWire.ts";
import { subjectVersion } from "../subjects.ts";

export const COLLABORATE = "core.change.collaborate", PAUSED_STATUS = "core.change.pausedStatus";
export type Purpose = "pause" | "cancel" | "assess";
export interface Command { v: 1; link: ReviewLink; id: string; purpose: Purpose; branch?: string }
export interface Address { provider: string; sessionId: string; turnId: string }
export interface Reply extends Partial<Address> {
  id: string;
  link: ReviewLink;
  state: "accepted" | "undelivered" | "unconfirmed";
}
export type Collaborate = (command: Command) => Promise<Reply>;
export type Steering = { address(): Address | undefined; send(target: Address, prompt: string): Promise<boolean> };

export function isCommand(input: unknown): input is Command {
  if (!input || typeof input !== "object") return false;
  const { id, purpose, branch, ...query } = input as Command;
  return isChangeQuery(query) && typeof id === "string" && /^[a-zA-Z0-9_-]{1,100}$/.test(id)
    && ["pause", "cancel", "assess"].includes(purpose)
    && (branch === undefined || purpose === "assess" && typeof branch === "string" && /^[A-Za-z0-9][\w./-]{0,120}$/.test(branch)
      && !branch.includes("..") && !branch.includes("//") && !branch.endsWith("/"));
}
const same = (a: ReviewLink, b: ReviewLink) => a.nodeId === b.nodeId && a.deliveryId === b.deliveryId && a.rev === b.rev
  && a.attemptId === b.attemptId && a.jobRef === b.jobRef;
export const unsent = ({ id, link }: Command): Reply => ({ id, link, state: "undelivered" });
export const unknown = ({ id, link }: Command): Reply => ({ id, link, state: "unconfirmed" });

export function checked(command: Command, value: unknown): Reply {
  const reply = value as Reply | undefined;
  if (!reply?.link || reply.id !== command.id || !same(reply.link, command.link)) return unknown(command);
  if (reply.state === "undelivered") return unsent(command);
  const { provider, sessionId, turnId } = reply;
  if (provider !== "codex" || ![sessionId, turnId].every(one => typeof one === "string" && /^[^\s\x00-\x1f]{1,240}$/.test(one)))
    return unknown(command);
  return { ...unknown(command), provider, sessionId, turnId, state: reply.state === "accepted" ? "accepted" : "unconfirmed" };
}

// 暂停不增加任何权限。执行端只收枚举和经过校验的分支名，不转发聊天正文、外部链接或模型自己拼出来的指令。
function instruction(command: Command) {
  if (command.purpose === "assess") return "只读评估新增分支 " + (command.branch ?? "（尚未指定，先说明需要什么信息）")
    + " 与原任务的冲突和交付时机。原批准不覆盖新增范围，不得合并、推送或部署新增内容。原版本若已上线，不要重复发布。";
  return (command.purpose === "cancel" ? "取消本次任务。" : "请安全暂停本次任务。")
    + "保留现场，不再启动提交、推送、部署或其他变更。核实已发生的推送、CI 作业和实际环境版本。"
    + "仅有明确授权且确认是本次的作业才可按原授权处理 CI，否则只查状态。不要自动回滚、重试或重新发布。"
    + "回复停在哪一步、提交号、作业号、环境、已发生的影响和未确认的部分，取消失败要说明。";
}

export interface Collaboration {
  link: ReviewLink;
  held?: boolean;
  receipts?: Array<{ key: string; reply: Reply }>;
}
interface Running {
  record: Collaboration;
  steer?: Steering;
  save(): void;
}

// 单次运行持有的句柄才可以插话。重启、迟到回复或同编号另一轮都不能凭文件里的线程号另起会话。
export function openCollaboration() {
  const active = new Map<string, Running>();
  const collaborate: Collaborate = async command => {
    if (!isCommand(command)) return unsent(command);
    const one = active.get(command.link.jobRef);
    if (!one || !same(one.record.link, command.link)) return unsent(command);
    const { record, steer } = one, key = subjectVersion([command.purpose, command.branch]);
    const receipts = record.receipts ??= [];
    const prior = receipts.find(r => r.reply.id === command.id);
    if (prior) return prior.key === key ? prior.reply : unsent(command);
    if (command.purpose !== "assess") record.held = true;
    else if (record.held) return unsent(command);
    const address = steer?.address(), item = { key, reply: address ? { ...unknown(command), ...address } : unsent(command) };
    receipts.push(item);
    one.save();
    if (!address || !steer) return item.reply;
    try {
      if (await steer.send(address, instruction(command))) item.reply.state = "accepted";
    } catch { /* 回音丢失时不能重发，也不能把超时说成未送达。 */ }
    if (active.get(command.link.jobRef) === one) one.save();
    return item.reply;
  };
  return { active, collaborate };
}
