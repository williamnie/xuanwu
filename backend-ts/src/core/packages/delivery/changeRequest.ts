import type { ChangeFacts, ChangeTarget, ChangeTransport } from "./changeTypes.ts";
import type { ReleaseProfile } from "./effectTypes.ts";
import { subjectVersion } from "../../subjects.ts";

/** 提取改动本身，交付由单独的动作核实。 */
export function parseTask(original: string): { task: string; error?: string } {
  const parts = original.split(/(?<=[，。；,;\n])/);
  const removal = /^(?:(?:修完|改完|做完|完成后)[，、\s]*)?(?:请)?(?:先|直接|就)?(?:推上去|推送|上线|部署|发布|发版|提(?:个)?(?:PR|MR))$/i;
  const mentions = /(?:\bgit\s+push\b|\b(?:gh|glab)\s+(?:pr|mr)\s+(?:create|merge)\b|推上去|推到(?:远端|分支|线上)|推送到|部署到|上线到|发到生产|合并到(?:主分支|main)|发布到)/i;
  const safe = parts.filter(part => !removal.test(part.trim().replace(/[，。；,;]+$/, "").trim())).join("").trim().replace(/[，。；,;]+$/, "");
  return safe && !mentions.test(safe) ? { task: safe } : { task: "", error: "没法把修改要求和对外操作分清，请先说明只改什么" };
}

export async function checkEditedRemote(transport: ChangeTransport, target: ChangeTarget, after: ChangeFacts, profileJson?: string | null) {
  if (!after.hasRemote) return undefined;
  if (!profileJson) return "unknown" as const;
  const before = JSON.parse(profileJson) as { profile: ReleaseProfile; remoteBefore: string | null };
  const found = await transport.changePreflight?.(target, after).catch(() => undefined);
  if (!found) return "unknown" as const;
  return found.remoteBefore === before.remoteBefore && subjectVersion(found.profile) === subjectVersion(before.profile) ? "unchanged" as const : "changed" as const;
}
