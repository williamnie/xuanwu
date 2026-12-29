import type { ChangeStart } from "../node/deliveryChangeWire.ts";
import type { ChangeAuthor, ChangeFacts, ChangeLimit, ChangeTarget, OriginalSessionGuard } from "./changeTypes.ts";
import type { Usual } from "../code.ts";
import type { ReviewLink } from "./reviewTypes.ts";
import { factsKey } from "./changeEvidence.ts";

export function editStart(link: ReviewLink, target: ChangeTarget, args: Record<string, unknown>, before: ChangeFacts,
  limit: ChangeLimit, gateRef: string, task: string, author?: ChangeAuthor, originalSession?: OriginalSessionGuard): ChangeStart {
  const usual = author ? undefined : args.usual as Usual | undefined, said = typeof args.agent === "string" ? args.agent.replace(/^@/, "").split("@")[0] || undefined : undefined;
  // 和本机一样：项目上定的模型只配项目上定的那家；交回原作者的，沿用它上次的。
  const same = usual?.agent && (!said || said.toLowerCase() === usual.agent) ? usual : undefined;
  const word = (key: "model" | "effort") => typeof args[key] === "string" ? args[key] : same?.[key];
  const speed = args.speed === "fast" || args.speed === "standard" ? args.speed : same?.speed;
  return { v: 1, link, cwd: target.cwd, ...(before.dirty ? { beforeKey: factsKey(before) } : {}), task, limit, gateRef, expiresAt: Date.now() + 45_000, // 新的执行机只看自己的钟，这个留给还没更新的
   
    block: [], options: { agent: said ?? usual?.agent, model: word("model"), effort: word("effort"), speed },
    ...(author ? { author } : {}), ...(originalSession ? { originalSession } : {}) };
}
