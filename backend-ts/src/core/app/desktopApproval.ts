import type { Core } from "../core.ts";
import type { Cause, Pending } from "../gateRows.ts";
import { subjectVersion } from "../subjects.ts";
import { Refused } from "../turn.ts";
import type { Ask } from "../web/asks.ts";
import { feedOf } from "./feed.ts";

// 版本绑定这次启动和一项操作。标题、说明、已读时间和其他待办不参与。
// W 编号在这次启动内唯一，对应一条不可替换的网页请求，重启后可能重用。
export function approvalVersion(core: Core, item: Pending | { ref: string; at?: number }): string | undefined {
  if (!("action" in item)) return item.at === undefined ? undefined : subjectVersion([core.instanceId, item.ref, item.at]);
  if (item.state !== "card" || (item.latest_at !== null && item.latest_at <= core.clock.now())) return undefined;
  const { releasedAt } = JSON.parse(item.cause) as Cause;
  return subjectVersion([core.instanceId, item.id, item.kind, item.created_at, releasedAt,
    item.action, item.args, item.spec, item.root, item.latest_at]);
}

// 只从设备此刻能看到的确认卡取详情，隐藏、稍后处理和倒计时都不能签。
export function desktopApproval(core: Core, ref: string, asks: Ask[], skew: number, deviceId: string) {
  const item = feedOf(core, skew, asks, deviceId).items.find(one => one.type === "card" && one.card.id === ref);
  const card = item?.type === "card" ? item.card : undefined;
  const pending = ref.startsWith("W") ? asks.find(one => one.ref === ref) : core.gate.row(Number(ref.slice(1)));
  const version = pending && approvalVersion(core, pending);
  if (!version || card?.kind !== "decide" || card.intent !== "confirm" || card.primary?.decision !== "approve"
    || card.subject_ref.type !== "action_proposal" || card.subject_ref.id !== ref) throw new Refused("这条待办已经变了，请重新查看。");
  return { card, version };
}
