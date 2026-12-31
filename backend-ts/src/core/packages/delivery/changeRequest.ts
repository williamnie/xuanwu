import { forbidsDeploy, NO } from "./releaseWords.ts";
import type { Candidate } from "./changeEvidence.ts";
import type { ChangeLimit, ChangeTarget, ChangeTransport, Preflight } from "./changeTypes.ts";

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

/** 代码早就写好了，只要推或者上线。先让代码 AI 看清楚，真的推和上线等主人点头再另外交代。 */
export function shipTask(words: string, limit: "push" | "deploy"): string {
  const what = limit === "deploy" ? "上线" : "推送";
  return `主人要${what}的是现在这版代码，原话：${words.trim()}

这一步先别改代码，也别推、别上线，那些等主人点头以后再交代给你。先看清仓库里怎么写推送和上线的步骤，把相关的测试跑一遍，说清现在这版能不能${what}，有什么要先处理。

## 验收
说清了现在这版能不能${what}，测试跑过了，没跑的写明没跑`;
}

/** 交活时远端是什么样。mine 是这件活第一个提交往后的，已经在远端上就要停下；别人推的只提一句。 */
export async function checkEditedRemote(transport: ChangeTransport, target: ChangeTarget, after: Candidate, mine: string[], profileJson?: string | null): Promise<Candidate["outbound"]> {
  if (!after.hasRemote) return undefined;
  if (!profileJson) return "unknown";
  const before = JSON.parse(profileJson) as Preflight;
  const found = await transport.changePreflight?.(target, after).catch(() => undefined);
  if (!found) return "unknown";
  if (found.remoteBefore === before.remoteBefore && found.profile.targetKey === before.profile.targetKey) return "unchanged";
  return found.remoteBefore && mine.includes(found.remoteBefore) ? "changed" : "moved";
}

/** 禁的就是这个动作本身。后面还跟着别的东西的，说的是那个东西，不是交付范围。 */
const forbids = (words: string, what: string) => new RegExp(`${NO}(?:${what})(?=$|[，。；：、！,.;:!\\s]|代码|改动|分支|到${PLACE})`, "im").test(words);

/** “为空时不提交”说的是界面。测试没过就不提交，说的还是代码。 */
const uiCase = (text: string) => /(?<![临同暂及实小平])时|如果|若|当(?![前天])|一旦|为空|空白|没填|未填|不过|点击/.test(text) && !/测试|检查|构建|编译/.test(text);
const LEAD = /(?:^|先|暂时|暂|但|但是|也|请|这次|本次|本轮|代码|改动|修改|(?:改|修|做|弄|写|测|完成)(?:完|好)?(?:了|后|以后|之后)?)$/;
/** 点明是代码的、用 commit 的一定算。只说“不提交”的，单独成句或接在交代后面才算。 */
function bansCommit(words: string): boolean {
  if (forbids(words, "(?:git\\s+)?commit") || new RegExp(`${NO}提交(?:代码|改动|分支|到\\s*${PLACE})`, "i").test(words)) return true;
  const parts = words.split(new RegExp(`[\\n，。！、；：,.!;:]|\\s+(?=${NO})`)).map(part => part.trim().replace(/^[-*]\s+/, ""));
  return parts.some((part, i) => {
    const no = new RegExp(`(${NO})提交$`).exec(part);
    if (!no) return false;
    const before = part.slice(0, no.index).trim(), last = parts[i - 1] ?? "";
    if (uiCase(before) || !before && uiCase(last) && /^(?:如果|若|当|一旦)|(?:时|为空|没填|未填)$/.test(last)) return false;
    // “点两下不提交”多半是在说界面，“首页不要提交”是在交代。
    return no[1].trim() !== "不" || LEAD.test(before);
  });
}

/** 模型可以把原话整理为任务，但不能漏掉更窄的当次范围。shipOnly 是只推只上线，本来就不改不提交。 */
export function changeScope(task: string, ownerWords: string, requested: unknown, shipOnly = false): { limit: ChangeLimit; error?: string } {
  const words = ownerWords + "\n" + task.split(/\n\n项目 [^\n]+ 的名片，只是参考/, 1)[0];
  if (/只(?:读|看|查|做评审|做检查)(?:[，、,\s]*不(?:改|写|动手))?(?=$|[，。；、！,;!\s])|仅查看(?=$|[，。；、！,;!\s])|(?:先别|不要|禁止|不许)(?:动手|执行|操作)(?=$|[，。；、！,;!\s])/m.test(words)
    || !shipOnly && /(?:先别|不要|禁止|不许)(?:改代码|改文件|修改文件|动手修改|写入)(?=$|[，。；、！,;!\s])/m.test(words)) {
    return { limit: "local", error: "主人说只看或不改，这次没有派修改或发布" };
  }
  if (!shipOnly && bansCommit(words)) return { limit: "local" };
  if (requested !== "push" && requested !== "deploy" || /只(?:做|改|留在)?本地(?!化)|提交就停/.test(words)
    || forbids(words, "(?:git\\s+)?push|推送?|推上去")) return { limit: "commit" };
  if (requested === "deploy" && (forbidsDeploy(ownerWords, words.slice(ownerWords.length + 1)) || /只推(?:送|上去)?[，。；、！,;!\s]/.test(words))) return { limit: "push" };
  return { limit: requested };
}

/** 新请求及同一候选重新申请，都保留主人要求“先问我”的限制。 */
export function askBeforeShip(task: string, owner = "") {
  return /(?:问我|我确认|我同意|我批准|我点头).{0,8}(?:再|才)(?:推|上线|发布|部署)|(?:推|上线|发布|部署).{0,8}先问我/.test(owner + "\n" + task);
}
