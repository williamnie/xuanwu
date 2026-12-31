import { PAUSED_STATUS } from "../../collaboration/wire.ts";
import type { ChangeTransport } from "../delivery/changeTypes.ts";
import type { ReviewLink } from "../delivery/reviewTypes.ts";
import { CHANGE_START, CHANGE_STATUS, CHANGE_STOP, isChangeStart, matchingChange, type ChangeReceipt } from "./deliveryChangeWire.ts";
import type { About } from "./hands.ts";
import { INSPECT_TIMEOUT } from "./deliveryWire.ts";

/** 连着的那台说过它能接改代码的活。 */
export const canTakeChanges = (about?: About, send = false) => (!send || about?.delivery?.direct === true) && about?.delivery?.v === 1 && about.delivery.attemptReceipts === true && Array.isArray(about.delivery.managedWrite) && about.delivery.managedWrite.length > 0;

export function remoteChangeClient(
  send: (node: string, method: string, body: unknown, timeout: number) => Promise<unknown>,
  canWrite: (node: string, send?: boolean) => boolean,
): NonNullable<ChangeTransport["remoteChanges"]> {
  const unknown = (link: ReviewLink): ChangeReceipt => ({ link, state: "unknown", observedAt: Date.now() });
  async function request(link: ReviewLink, method: string, body: unknown, timeout = INSPECT_TIMEOUT) {
    const value = await send(link.nodeId, method, body, timeout).catch(() => undefined);
    return matchingChange(value, link) ? value : unknown(link);
  }
  return {
    supports: canWrite,
    start(input) {
      if (!isChangeStart(input) || !canWrite(input.link.nodeId, !!(input.send || input.shipOnly))) {
        return Promise.resolve({ ...unknown(input.link), state: "notStarted", reason: input.send ? "执行机还不支持直接交付，请更新后再派" : "这台节点还不能接这次受管修改" });
      }
      return request(input.link, CHANGE_START, input, 2 * INSPECT_TIMEOUT);
    },
    pausedStatus: link => request(link, PAUSED_STATUS, { v: 1, link }),
    status: link => request(link, CHANGE_STATUS, { v: 1, link }),
    stop: link => request(link, CHANGE_STOP, { v: 1, link }),
  };
}
