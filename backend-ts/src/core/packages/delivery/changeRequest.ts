import { forbidsCommit } from "../code.ts";
import type { ChangeFacts, ChangeLimit, ChangeTarget, ChangeTransport } from "./changeTypes.ts";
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

/** 模型可以把原话整理为任务，但不能漏掉更窄的当次范围。 */
export function changeScope(task: string, ownerWords: string, requested: unknown): { limit: ChangeLimit; error?: string } {
  const words = ownerWords + "\n" + task.split(/\n\n项目 [^\n]+ 的名片，只是参考/, 1)[0];
  if (/只(?:读|看|查|做评审|做检查)(?:[，、,\s]*不(?:改|写|动手))?(?:[，。；、！,;!\s]|$)|(?:先别|不要|禁止|不许)(?:改代码|改文件|修改文件|动手修改|写入)/.test(words)) {
    return { limit: "local", error: "主人说只看或不改，这次没有派修改" };
  }
  const deny = "(?:别|不要|不用|无需|禁止|不允许|不许|暂不|不)(?:自行|自动|直接)?\\s*";
  if (forbidsCommit(words) || new RegExp(deny + "(?:提交(?:代码|改动)?|(?:git\\s+)?commit\\b)", "i").test(words)) return { limit: "local" };
  if (requested !== "push" && requested !== "deploy" || /只(?:做|改|留在)?本地|提交就停/.test(words) ||
    new RegExp(deny + "(?:推(?:送|上去|到远端)?|(?:git\\s+)?push\\b)", "i").test(words)) return { limit: "commit" };
  if (requested === "deploy" && (new RegExp(deny + "(?:部署|上线|发布|发版|deploy\\b)", "i").test(words) || /只推(?:送|上去)?[，。；、！,;!\s]/.test(words))) {
    return { limit: "push" };
  }
  return { limit: requested };
}

/** 新请求及同一候选重新申请，都保留主人要求“先问我”的限制。 */
export function askBeforeShip(task: string, owner = "") {
  return /(?:问我|我确认|我同意|我批准|我点头).{0,8}(?:再|才)(?:推|上线|发布|部署)|(?:推|上线|发布|部署).{0,8}先问我/.test(owner + "\n" + task);
}
