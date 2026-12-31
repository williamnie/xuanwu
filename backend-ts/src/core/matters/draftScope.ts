import { releaseEnvironment } from "../packages/delivery/deploymentRead.ts";
import { allowedClauses, releaseWords } from "../packages/delivery/releaseWords.ts";
import { Refused } from "../turn.ts";
import type { DeliveryFact } from "./contracts.ts";

export function acknowledgement(text: string) {
  return /^(?:收到|我看看|好的?[，,。！! ]|我先|稍等|我会|(?:明早|晚点|稍后).{0,15}(?:给你|发你|回复|答复|交付|处理|回你))/.test(text.trim());
}

/** 交付事实不能代替回信内容。这里只拦明确矛盾或只有应答的稿件，不从正文推断新的责任。 */
export function checkDraftScope(text: string, deliveries: DeliveryFact[]) {
  if (!deliveries.length) return;
  const result = /已(?:经)?(?:更新|部署|发布|上线|发到|上到|提交|交付|推送|合入|修复|验收|核实)|(?:部署|上线|发布|推送|交付|修|办|改)(?:好|完|了|成功)|完成|可用|生效|\b(?:deployed|released|done)\b/i.test(text);
  if (!result && (acknowledgement(text) || /^(?:好的?|知道了|我看下|稍后再回)[。！!\s]*$/.test(text.trim())))
    throw new Refused("草稿只回应了对方，还没交代这次的结果。请补上已核实的内容");

  const commits = deliveries.map(d => d.commit.toLowerCase()).filter(Boolean);
  if (commits.length) {
    const versions = [...text.matchAll(/(?<![a-z0-9])[0-9a-f]{7,64}(?![a-z0-9])/gi)]
      .filter(m => /[a-f]/i.test(m[0]) || m[0].length >= 40 || !result || /(?:版本|提交号?|sha|commit)[:：\s]*$/i.test(text.slice(0, m.index)));
    if (versions.length && !result) throw new Refused("只给出提交号还没说清结果，请说明本次实际交付了什么");
    if (versions.some(m => !commits.some(oid => oid.startsWith(m[0].toLowerCase()))))
      throw new Refused("草稿中的版本和这次核实的提交对不上，请先确认版本");
  }

  const targets = new Set(deliveries.filter(d => !d.mode).map(d => d.environment));
  if (!targets.size) return;
  const stated = new Set<string>();
  for (const clause of allowedClauses(text)) {
    if (/(?:没(?:有)?|未)(?:动|变|发布|部署|上线)|保持不变/.test(clause)) continue;
    const target = releaseEnvironment(clause);
    if (target) stated.add(target);
    else for (const env of releaseWords(clause).mentioned) stated.add(env);
  }
  if (stated.size && (stated.size !== targets.size || [...stated].some(env => !targets.has(env))))
    throw new Refused("草稿里的发布环境和已核实的交付对不上，请逐项核对");
}
