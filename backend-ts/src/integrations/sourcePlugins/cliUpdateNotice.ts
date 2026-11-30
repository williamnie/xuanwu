/** 依赖程序新版本提醒：经联系我渠道（有 App 走 App），同一程序同一版本只说一次（幂等键带版本号）。 */
import type { RunnerDatabase } from "../../db/database.ts";
import { sendContactMessage } from "../../pi/contact/contactDelivery.ts";
import type { CliUpdateStatus } from "./pluginCliUpdates.ts";

/** 提醒文案：说清楚哪个程序、新旧版本、去哪升级。 */
export function cliUpdateNoticeText(status: CliUpdateStatus, names: string[]): string {
  const owner = names.length ? `${names.join("、")}用的 ` : "";
  const how = status.method === "manual"
    ? "这个程序的安装方式玄武没法代为升级，请按插件的安装说明手动升级。"
    : "要升级的话，到「设置 → 来源插件」打开插件详情点「升级」；升级完插件会自动重启。";
  return `${owner}${status.bin} 有新版本 ${status.latest}（你现在用的是 ${status.current}），新版本可能带来新功能。${how}`;
}

export function sendCliUpdateNotice(db: RunnerDatabase, status: CliUpdateStatus, names: string[]): string {
  return sendContactMessage(db, {
    kind: "pi_user_notice",
    text: cliUpdateNoticeText(status, names),
    summary: `${status.bin} 有新版本 ${status.latest}`,
    idempotencyKey: `source_plugin.cli_update:${status.bin}:${status.latest}`,
    sourceEventID: `cli_update:${status.bin}:${status.latest}`,
    payload: { source: "source_plugin.cli_update", bin: status.bin, current: status.current, latest: status.latest }
  }).status;
}
