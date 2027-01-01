import { ACK } from "./ownerDeferral.ts";
import type { Core } from "../core.ts";
import type { Obligation } from "./contracts.ts";
import { reference } from "./decisions/evidence.ts";
import { evidence, readChat } from "./sources.ts";
import { matterKey } from "./store.ts";

// 查证类的活只能交代“查清了什么”。所以反过来认：每一句都能确认是在问情况，才算查完即办完；拿不准的一律还欠着。
export const act = /发布|部署|上线|发版|上(?=\s*(?:dev|test|prod|uat|stag|qa|测试|生产|正式|预发))|合并|合入|回滚|重启|修|改|升级|迁移|调整|优化|完善|重构|开发|实现|接入|新增|增加|添加|加[上个一]|删|移除|去掉|替换|恢复|创建|开通|授权|权限|配置一?下|设置|变成|换|推|切|发(?![现生])|处理|解决|搞定|弄|付款|退款|转账|下单|预[订约]|报销|转告|转达|通知|安排|登记|\b(?:deploy|release|publish|ship|merge|push|roll ?back|fix|implement|add|remove|delete|restart|upgrade|migrate|change|update|make)/iu;
const subject = /(?:流程|流水线|步骤|方案|计划|状态|进度|情况|记录|日志|时间|日期|结果|原因|路径|文档|说明|版本|范围|规范|要求|影响|风险|差异|配置|内容|数据|列表|故障|异常|报错|错误|修改|更新|\b(?:status|logs?|paths?|plan|notes|process|failures?|errors?|versions?|results?))[\s。.!！?？]*$/iu;
const wonder = /为什么|为何|怎么(?!还|不|没|又)|怎样|如何|什么|哪|几[号点天个次]|多久|多少|何时|是否|是不是|有没有|能否|能不能|谁|[了过]吗|[了过]没有?[？?]?$|有[^，,]{0,8}吗|\b(?:what|why|how|when|where|which|who|whether|if)\b/iu;
const lead = /^(?:去|来|一起)?(?:调研|调查|了解|知道|查(?!收|封|杀)|核[对实查]|确认|排查|检查|看(?!着|情况|板)|评估|说明|解释|梳理|分析|比较|对比|统计|告诉我|check|investigate|find out|look into|explain|compare|tell me)\s*(?:一?下|一?看|清楚?|到|了)*\s*/iu;
const polite = /^(?:@\S+\s*|\d{1,2}\s*[.、:：)）]\s*|请|麻烦|劳烦|辛苦|你们?|您|能不能(?=帮|查|看)|能否(?=帮|查|看)|能(?=帮|查|看)|可以(?=帮|查|看)|帮(?:我们?|忙)?|替我|给我|我们?|需要|想|先|现在|今天|顺手|那|这边|please\s+|(?:can|could) you\s+|\s+)+/iu;
const filler = /^(?:你好|您好|在吗|在不在|hi|hello|谢谢[你您啦了]?|多谢|感谢|辛苦了?|急|不急|有空的?时候?|[\p{Script=Han}]{1,3}(?:哥|姐|总|老师|工))[~～\s]*$/iu;
const wants = /请|麻烦|帮|替|把|给|需要|必须|应该|希望|记得|别|不要|能|可以|想|尽快|赶紧|要/u;
const background = /(?:[了过]|失败|报错|异常|不了|不开|不对|不上|不一致)$|^(?:刚才?|昨天|之前|上次)/u;
export const clauses = /[，,。；;！!\n]|(?<=[？?])|(?<!合)并且?|然后|接着|同时|以及|顺便|另外|之后|(?<!最)后(?!的|台|端|面|续)|再(?!次)|就(?!是|行|好)|\b(?:and|then)\b/iu;

type Meaning = "asks" | "told" | "nothing" | "unsure";
function meaning(raw: string): Meaning {
  const text = raw.trim();
  if (!text || filler.test(text)) return "nothing";
  const said = text.replace(polite, "").trim();
  if (!said) return "nothing";
  const head = lead.exec(said);
  if (head) {
    const rest = said.slice(head[0].length).trim();
    if (!rest) return "nothing"; // “看一下”没说看什么，要靠别的句子。
    if (/^看/.test(head[0]) && /(?:bug|问题|故障|缺陷|报错)[\s。!！]*$/iu.test(rest)) return "unsure"; // “看下这个 bug”多半是要修。
    return !act.test(rest) && !/把/.test(rest) || wonder.test(rest) || subject.test(rest) ? "asks" : "unsure";
  }
  const at = said.search(wonder);
  if (at >= 0 && !/帮|麻烦|替我|把|给(?!我)|能否|能不能|可以|尽快/u.test(said)) {
    // 动作摆在问句前面又不是在说那件事本身，例如“改成蓝色怎么样”，是在提要求。
    const before = said.slice(0, at);
    if (!act.test(before) || /(?:失败|报错|异常|流程|进度|状态|情况|原因|的\S{1,6}|时间|结果)\s*(?:是|有)?\s*$/u.test(before) || /^(?:已经?|刚|上次)/u.test(before) || /(?:环境|服务)$/u.test(before)) return "asks";
    return /^[了过](?:吗|没)/u.test(said.slice(at)) ? "asks" : "unsure";
  }
  return background.test(text) && !wants.test(text) ? "told" : "unsure";
}

/** 每一句都认得出，而且确实问了什么。说了现象没说要查什么、半句问半句要办的，都不算。 */
export function asksOnly(text: string): boolean {
  const all = text.split(/\n> 引用 /)[0].split(clauses).map(meaning);
  return all.includes("asks") && !all.includes("unsure");
}

/**
 * 这项责任查完就算办完吗。以原话为准，登记到分句的只看那一句。目标是主脑写的，只能收紧，不能把原话要的事写没了。
 * 原件读不到、撤回、改过，或同一件事里还带着别的来信，都不能证明。
 */
export function answeredByLooking(core: Core, id: string, ob: Obligation): boolean {
  const db = core.store, key = matterKey(id);
  const rows = db.all(`select s.*,p.segments,p.reply_to,s.id=o.request_id asked from matter_obligations o
    join matter_events e on e.matter_id=o.matter_id and e.status!='superseded' join source_events s on s.id=e.source_id and s.kind='chat'
    left join source_parts p on p.source_id=s.id where o.matter_id=? and o.id=? and (s.id=o.request_id or o.segment_id is null and s.origin='other'
      and not exists(select 1 from matter_obligations x where x.matter_id=o.matter_id and x.request_id=s.id)
      and not exists(select 1 from matter_links l where l.matter_id=o.matter_id and l.entity_type in ('supplement','request_followup','${ACK}')
        and l.entity_id=cast(s.id as text) and l.to_rev is null))`, key, ob.id);
  if (!rows.some(row => row.asked)) return false;
  const ok = rows.every(row => {
    if (row.unavailable || db.get(`select 1 from source_events where source=? and account_key=? and kind='chat' and native_id=? and id>?`,
      row.source, row.account_key, row.native_id, row.id)) return false;
    const fact = readChat(core, row);
    if (fact.unavailable || !fact.text?.trim()) return false;
    if (!row.asked) return asksOnly(fact.text);
    const { segmentId, ...whole } = ob.request;
    if (reference(evidence(fact)) !== reference(whole)) return false;
    const text = segmentId ? fact.segments?.find(one => one.id === segmentId)?.text : fact.text;
    return !!text && asksOnly(text);
  });
  if (!ok) return false;
  const goal = ob.deliverable.split(clauses).map(one => one.trim()).filter(Boolean);
  return goal.every(one => !act.test(one) || meaning(one) === "asks" || subject.test(one));
}
