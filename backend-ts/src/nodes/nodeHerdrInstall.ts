import { HerdrInstall } from "../providers/claude/herdrInstall.ts";
import type { NodeAgent, NodeCommandHandler } from "./agent.ts";

/** 中心下发的 herdr 一键安装：在节点本机后台安装，中心轮询进度；装好后重新检测并握手，让中心看到 Claude 可用。 */
export function nodeHerdrInstallHandlers(
  refresh: () => Promise<void>, create = (onInstalled: () => Promise<void>) => new HerdrInstall(onInstalled)
): Record<string, NodeCommandHandler> {
  let agent: NodeAgent | undefined;
  const herdr = create(async () => {
    await refresh();
    await agent?.refreshInfo();
  });
  return {
    "provider.herdr_install": async (_params, current) => {
      agent = current;
      return herdr.start();
    },
    "provider.herdr_install_status": async () => herdr.status()
  };
}
