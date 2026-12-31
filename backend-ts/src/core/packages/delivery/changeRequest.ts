import { forbidsDeploy, NO } from "./releaseWords.ts";
import type { Candidate } from "./changeEvidence.ts";
import type { ChangeFacts, ChangeLimit, ChangeTarget, ChangeTransport, Preflight } from "./changeTypes.ts";
import { roundCommits } from "./handover.ts";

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

/** 评审沿用整单的提交，外发只看本轮。拓扑列表中排在某个提交之后，不表示是它的后代。 */
export async function checkRemoteCommits(transport: ChangeTransport, target: ChangeTarget, after: Candidate, start: ChangeFacts,
  head?: string | null, before?: string | null): Promise<Candidate["outbound"]> {
  if (head === undefined) return "unknown";
  if (head === before) return "unchanged";
  if (!head) return before ? "moved" : undefined;
  const added = roundCommits(start, after);
  if (added.some(one => one.oid === head)) return "changed";
  // 没有开工远端快照的旧单，只能据本轮新认领的提交判断。旧提交可能早已推过。
  const ours = new Set((before === undefined ? added : after.commits ?? []).map(one => one.oid));
  if (!ours.size) return before === undefined ? undefined : "moved";
  if (before === null && ours.has(head)) return "changed";
  const base = before === undefined ? start.head : before;
  if (head === base) return;
  const range = await transport.changeHandover(target, { base, tip: head }).catch(() => undefined);
  if (!range?.ok || range.tip !== head || range.repository.root !== after.root || range.repository.gitDir !== after.gitDir ||
    range.repository.commonDir !== after.commonDir || range.repository.objectFormat !== after.objectFormat) return "unknown";
  if (range.commits.some(one => ours.has(one.oid))) return "changed";
  if (range.total > range.commits.length) return "unknown";
  return before === undefined ? undefined : "moved";
}

/** 旧派单沿用开工时核准的推送目标；接手和复测仍要检查所有远端变化。 */
export async function checkEditedRemote(transport: ChangeTransport, target: ChangeTarget, after: Candidate, start: ChangeFacts, profileJson?: string | null): Promise<Candidate["outbound"]> {
  if (!after.hasRemote) return undefined;
  if (!profileJson) return "unknown";
  const before = JSON.parse(profileJson) as Preflight;
  const found = await transport.changePreflight?.(target, after).catch(() => undefined);
  if (!found) return "unknown";
  if (found.profile.targetKey !== before.profile.targetKey || found.profile.ref !== before.profile.ref) return "moved";
  if (found.remoteBefore === before.remoteBefore) return "unchanged";
  return after.commits?.length ? checkRemoteCommits(transport, target, after, start, found.remoteBefore, before.remoteBefore) : "moved";
}

/** 禁的就是这个动作本身。后面还跟着别的东西的，说的是那个东西，不是交付范围。 */
const forbids = (words: string, what: string) => new RegExp(`${NO}(?:${what})(?=$|[，。；：、！,.;:!\\s]|代码|改动|分支|到${PLACE})`, "im").test(words);

/** 只认明确在写界面反应的：填了、点了、校验没过会怎样。在交代干活、说测试的都不算。 */
const UI = /为空|空白|没填|未填|漏填|校验(?:不过|没过|不通过|未通过|失败)|点击|双击|点(?:一|两|二|三|\d+)下/;
const WORK = /^(?:请|麻烦|帮我|先|再|把|将)*(?:修|改(?!成)|调|优化|新增|增加|加|补|排查|处理|重构|更新|实现|完成|做|写)|测试|检查|构建|编译|问题|反馈|报错|(?:但|但是|不过|先|暂时)$/;
const onScreen = (text: string) => UI.test(text) && !WORK.test(text);
/** 说了不提交就算数，除了明确在写界面反应的。拿不准时少做，不多做。 */
function bansCommit(words: string): boolean {
  if (forbids(words, "(?:git\\s+)?commit")) return true;
  for (const no of words.matchAll(new RegExp(`${NO}提交(?=$|[，。；：、！,.;:!\\s]|(代码|改动|分支|到\\s*${PLACE}))`, "gim"))) {
    // “先别”“暂不”“等我确认”是在叫人等，不是界面反应。
    if (no[1] || no[0].startsWith("暂") || /^[\s，,]*(?:等我|问我|我确认|我看)/.test(words.slice(no.index + no[0].length))) return true;
    const ahead = words.slice(0, no.index), parts = ahead.split(/[\n，。！；：,.!;:]/).map(part => part.trim());
    if (/\s$/.test(ahead) && parts.at(-1)) parts.push(""); // 空格隔开的也当成另起一句
    const here = parts.at(-1)!, last = parts.at(-2) ?? "";
    if (!(here ? onScreen(here) : onScreen(last) && /^(?:如果|若|当|一旦)|(?:时|后|的话)$/.test(last))) return true;
  }
  return false;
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
