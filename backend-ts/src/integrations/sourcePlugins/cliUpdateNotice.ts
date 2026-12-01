/** 依赖程序新版本提醒：经联系我渠道（有 App 走 App），同一程序同一版本只说一次（幂等键带版本号）。 */
import type { RunnerDatabase } from "../../db/database.ts";
import { sendContactMessage } from "../../pi/contact/contactDelivery.ts";
import type { CliUpdateStatus } from "./pluginCliUpdates.ts";
import { bt } from "../../i18n/text.ts";

/** 提醒文案：说清楚哪个程序、新旧版本、去哪升级。 */
export function cliUpdateNoticeText(status: CliUpdateStatus, names: string[]): string {
  const owner = names.length ? bt("b.integrations.sourcePlugins.cliUpdateNotice.2", { value: names.join(bt("b.integrations.sourcePlugins.cliUpdateNotice.1")) }) : "";
  const how = status.method === "manual"
    ? bt("b.integrations.sourcePlugins.cliUpdateNotice.3")
    : bt("b.integrations.sourcePlugins.cliUpdateNotice.4");
  return bt("b.integrations.sourcePlugins.cliUpdateNotice.5", { owner, bin: status.bin, latest: status.latest, current: status.current, how });
}

export function sendCliUpdateNotice(db: RunnerDatabase, status: CliUpdateStatus, names: string[]): string {
  return sendContactMessage(db, {
    kind: "pi_user_notice",
    text: cliUpdateNoticeText(status, names),
    summary: bt("b.integrations.sourcePlugins.cliUpdateNotice.6", { bin: status.bin, latest: status.latest }),
    idempotencyKey: `source_plugin.cli_update:${status.bin}:${status.latest}`,
    sourceEventID: `cli_update:${status.bin}:${status.latest}`,
    payload: { source: "source_plugin.cli_update", bin: status.bin, current: status.current, latest: status.latest }
  }).status;
}
