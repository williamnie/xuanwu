import { releaseEnvironment } from "../packages/delivery/deploymentRead.ts";
import { allowedClauses, releaseWords } from "../packages/delivery/releaseWords.ts";
import { Refused } from "../turn.ts";
import type { DeliveryFact, Obligation } from "./contracts.ts";

export function acknowledgement(text: string) {
  return /^(?:收到|我看看|好的?[，,。！! ]|我先|稍等|我会|(?:明早|晚点|稍后).{0,15}(?:给你|发你|回复|答复|交付|处理|回你))/.test(text.trim());
}

const noun = "(?:项目|仓库|分支|版本|提交|commit|tag)";
const courtesy = /^(?:你好|您好|hi|hello|收到|谢谢|辛苦了?|请问|(?:我)?想?(?:确认|问|请教)一?下|麻烦(?:你|您)?(?:确认|说|告诉我)一?下)$/iu;
// 只由这几个词拼成的才认。没有“我”、没有别的动作，写不出承诺和结果。
const please = "(?:(?:麻烦|请)?(?:你|您)?(?:确认|告诉我|说)(?:一?下)?|(?:我)?想?(?:确认|问)一?下)?";
const lead = "(?:请问|那|你|您|这次|本次|具体|是|指|说|要|想|需要|发布?|部署|上线?|更新|用|新版|的)*";
const asks = [
  new RegExp(`^${please}${lead}(?:(?:哪一?个|哪些|什么)(?:版本号|提交号|${noun})(?:的)?(?:新版|版本|分支|代码)?|哪一?版)(?:呢|呀|啊)?$`, "iu"),
  new RegExp(`^${please}${lead}${noun}(?:号|名|名称)?是?(?:多少|什么|哪一?个)(?:呢|呀|啊)?$`, "iu"),
];
// “是发 main”可能是在告诉对方，要有“是不是”“吗”或问号才算问。
const guess = new RegExp(`^(?:请问|那|这次)*(是不是|是)(?:要|想)?(?:发布?|部署|上|用)?(?:最新的?)?[a-z0-9][\\w./-]*(?:的)?${noun}?(吗|么)?([？?])?$`, "iu");
const places = /生产|正式|线上|测试|开发|预发|环境|prod|live|stag|dev|test|uat|qa/iu;

/**
 * 整段话只在问清是哪个项目、哪个版本。每个短句都得认得出，夹了承诺、结果、环境、时间或别的事就不算。
 * 认不出的照旧要有核实过的交付，不放宽。
 */
export function onlyAsksWhich(text: string): boolean {
  const parts = text.split(/[，,。；;！!\n]|(?<=[？?])/u).map(one => one.replace(/\s+/gu, "")).filter(Boolean);
  const questions = parts.filter(one => !courtesy.test(one.replace(/[？?]$/u, "")));
  return text.length <= 200 && !places.test(text) && questions.length > 0 && questions.every(one => {
    const yes = guess.exec(one);
    return yes ? yes[1] === "是不是" || !!yes[2] || !!yes[3] : asks.some(ask => ask.test(one.replace(/[？?]$/u, "")));
  });
}

/** 不看正文，这项责任现在能不能先问清版本。 */
export function canClarify(ob: Obligation, all: readonly Obligation[], count: number): boolean {
  return !!ob.target && count === 1 && all.length === 1 && all[0].id === ob.id && ["pending","responded"].includes(ob.progress)
    && !ob.evidence.some(one => one.kind === "delivery");
}

/** 问清版本的稿子要满足的全部条件。拟稿、核对和发送前都用这一份，光标个用途不算数。 */
export function mayClarify(text: string, ob: Obligation, all: readonly Obligation[], count: number): boolean {
  return canClarify(ob, all, count) && onlyAsksWhich(text);
}

// “验收通过的是哪一版”是在问，不是在报结果。只给下面的提示用，能不能出稿仍按上面和 claimsResult 判。
const askedWhich = new RegExp(`^(?!.*我(?!想)).*(?:哪一?版|(?:哪一?个|哪些|什么)${noun})(?:呢|呀|啊)?[？?]?$`, "iu");
const asking = /[？?]$|(?:吗|么|呢)$|哪一?[个版]|是不是/u;
const promises = /(?:我(?!想)|马上|立即|立刻|这就|稍后|晚点|今晚|明天|明早|回头|待会).{0,12}(?:发|部署|上线|更新|处理|弄|办|修|改|推|合)/u;

/** 本来就在问，只是写得太杂，才说可以怎么改。陈述、承诺和说了结果的不提，免得教它换个说法再交。 */
export function clarifyHint(text: string): string {
  const parts = text.split(/[，,。；;！!\n]|(?<=[？?])/u).map(one => one.replace(/\s+/gu, "")).filter(Boolean);
  return parts.some(one => asking.test(one)) && !claimsResult(parts.filter(one => !askedWhich.test(one)).join("\n")) &&
    !parts.some(one => !asking.test(one) && promises.test(one))
    ? "。要是想先问清对方，可以再交一次 draft_reply，reply_text 只写一个简单问题，问是哪个项目、分支或版本。不写环境、时间、结果和承诺，几件事不合在一起问。照样出卡等主人点" : "";
}

const result = /已(?:经)?(?:更新|部署|发布|上线|发到|上到|提交|交付|推送|合入|修复|验收|核实)|(?:部署|上线|发布|推送|交付|修|办|改)(?:好|完|了|成功)|完成|可用|生效|\b(?:deployed|released|done)\b/i;

/** 有没有一句在说事情办成了。问句、还没办、等办好再说的不算，只说核实过也不算。 */
export function claimsResult(text: string) {
  return text.split(/[，,。；;！!\n]|(?<=[？?])/).some(one => !/[？?吗没未不待等]|再|就|之?后|告诉|通知/.test(one) &&
    (result.test(one.replace(/已(?:经)?(?:核实|提交)/g, "")) || /搞定|处理好|验收/.test(one)));
}

/** 交付事实不能代替回信内容。这里只拦明确矛盾或只有应答的稿件，不从正文推断新的责任。 */
export function checkDraftScope(text: string, deliveries: DeliveryFact[]) {
  if (!deliveries.length) return;
  const stated = result.test(text);
  if (!stated && (acknowledgement(text) || /^(?:好的?|知道了|我看下|稍后再回)[。！!\s]*$/.test(text.trim())))
    throw new Refused("草稿只回应了对方，还没交代这次的结果。请补上已核实的内容");

  const commits = deliveries.map(d => d.commit.toLowerCase()).filter(Boolean);
  if (commits.length) {
    const versions = [...text.matchAll(/(?<![a-z0-9])[0-9a-f]{7,64}(?![a-z0-9])/gi)]
      .filter(m => /[a-f]/i.test(m[0]) || m[0].length >= 40 || !stated || /(?:版本|提交号?|sha|commit)[:：\s]*$/i.test(text.slice(0, m.index)));
    if (versions.length && !stated) throw new Refused("只给出提交号还没说清结果，请说明本次实际交付了什么");
    if (versions.some(m => !commits.some(oid => oid.startsWith(m[0].toLowerCase()))))
      throw new Refused("草稿中的版本和这次核实的提交对不上，请先确认版本");
  }

  const targets = new Set(deliveries.filter(d => !d.mode).map(d => d.environment));
  if (!targets.size) return;
  const named = new Set<string>();
  for (const clause of allowedClauses(text)) {
    if (/(?:没(?:有)?|未)(?:动|变|发布|部署|上线)|保持不变/.test(clause)) continue;
    const target = releaseEnvironment(clause);
    if (target) named.add(target);
    else for (const env of releaseWords(clause).mentioned) named.add(env);
  }
  if (named.size && (named.size !== targets.size || [...named].some(env => !targets.has(env))))
    throw new Refused("草稿里的发布环境和已核实的交付对不上，请逐项核对");
}
