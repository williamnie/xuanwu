import { forbidsCommit } from "../code.ts";
import type { ChangeFacts, ChangeLimit, ChangeTarget, ChangeTransport } from "./changeTypes.ts";
import type { ReleaseProfile } from "./effectTypes.ts";
import { subjectVersion } from "../../subjects.ts";

const PLACE = "(?:远端|远程|线上|生产|测试|正式|预发|主分支|main|master|origin|dev|staging|github|gitlab)";
/** 整句只说对外动作的。句子里只是提到推送、部署的不算，那是要改的东西。 */
const SHIPPING = new RegExp("^(?:(?:修完|改完|做完|完成后|然后|再|并)[，、\\s]*)*(?:请)?(?:先|直接|就)?" +
  `(?:(?:推上去|推送|推|上线|部署|发布|发版|合并)(?:到\\s*${PLACE}(?:\\s*${PLACE})*\\s*(?:仓库|分支|环境|上)*)?|提(?:个)?(?:PR|MR)|git\\s+push(?:\\s+[\\w./-]+)*|(?:gh|glab)\\s+(?:pr|mr)\\s+(?:create|merge))$`, "i");

/** 提取改动本身，对外动作由单独的动作核实；执行器那边另有“不推送、不上线”的规矩。 */
export function parseTask(original: string): { task: string; error?: string } {
  const parts = original.split(/(?<=[，。；,;\n])/);
  const safe = parts.filter(part => !SHIPPING.test(part.trim().replace(/[，。；,;]+$/, "").trim())).join("").trim().replace(/[，。；,;]+$/, "");
  return safe ? { task: safe } : { task: "", error: "只说了推送或上线，没说要改什么，请先说明改什么" };
}

export async function checkEditedRemote(transport: ChangeTransport, target: ChangeTarget, after: ChangeFacts, profileJson?: string | null) {
  if (!after.hasRemote) return undefined;
  if (!profileJson) return "unknown" as const;
  const before = JSON.parse(profileJson) as { profile: ReleaseProfile; remoteBefore: string | null };
  const found = await transport.changePreflight?.(target, after).catch(() => undefined);
  if (!found) return "unknown" as const;
  return found.remoteBefore === before.remoteBefore && subjectVersion(found.profile) === subjectVersion(before.profile) ? "unchanged" as const : "changed" as const;
}

const NO = "(?:别|不要|不用|无需|禁止|不允许|不许|暂不|不)(?:自行|自动|直接)?\\s*";
/** 禁的就是这个动作本身。后面还跟着别的东西的，说的是那个东西，不是交付范围。 */
const forbids = (words: string, what: string) => new RegExp(`${NO}(?:${what})(?=$|[，。；：、！,.;:!\\s]|代码|改动|分支|到${PLACE})`, "im").test(words);

/** 模型可以把原话整理为任务，但不能漏掉更窄的当次范围。 */
export function changeScope(task: string, ownerWords: string, requested: unknown): { limit: ChangeLimit; error?: string } {
  const words = ownerWords + "\n" + task.split(/\n\n项目 [^\n]+ 的名片，只是参考/, 1)[0];
  if (/只(?:读|看|查|做评审|做检查)(?:[，、,\s]*不(?:改|写|动手))?(?:[，。；、！,;!\s]|$)/.test(words)
    || /(?:先别|不要|禁止|不许)(?:改代码|改文件|修改文件|动手修改|写入)(?=$|[，。；、！,;!\s])/m.test(words)) {
    return { limit: "local", error: "主人说只看或不改，这次没有派修改" };
  }
  if (forbidsCommit(words) || forbids(words, "(?:git\\s+)?commit|提交")) return { limit: "local" };
  if (requested !== "push" && requested !== "deploy" || /只(?:做|改|留在)?本地(?!化)|提交就停/.test(words)
    || forbids(words, "(?:git\\s+)?push|推送?|推上去")) return { limit: "commit" };
  if (requested === "deploy" && (forbids(words, "部署|上线|发布|发版|deploy") || /只推(?:送|上去)?[，。；、！,;!\s]/.test(words))) return { limit: "push" };
  return { limit: requested };
}

/** 新请求及同一候选重新申请，都保留主人要求“先问我”的限制。 */
export function askBeforeShip(task: string, owner = "") {
  return /(?:问我|我确认|我同意|我批准|我点头).{0,8}(?:再|才)(?:推|上线|发布|部署)|(?:推|上线|发布|部署).{0,8}先问我/.test(owner + "\n" + task);
}
