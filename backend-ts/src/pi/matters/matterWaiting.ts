import type { RunnerDatabase } from "../../db/database.ts";
import { OWNER_STOPPED_SQL } from "./matterEventKinds.ts";
import { appendMatterEvent, getMatter, resolveMatterId, setMatterStatus } from "./matterStore.ts";

export function resolveWaitingPerson(db: RunnerDatabase, value: string): string | null {
  const person = value.trim();
  const rows = db.sqlite.query<{ key: string }, [string, string, string]>(`
    select source || ':' || person_key as key from inbox_people
    where source || ':' || person_key = ? or person_key = ? or lower(display_name) = lower(?) limit 2
  `).all(person, person, person);
  return rows.length === 1 ? rows[0]!.key : null;
}

/**
 * 说事时到处都会出现的词，重合了也看不出是同一件事，不算分。这里只放办事步骤、空泛的名词、时间和口语，不放具体的产品或事物。
 * 名单不全没关系：没列到的常用词还要连成够长的一段才算数。
 */
const COMMON_HAN = new RegExp([
  "继续|开始|完成|结束|处理|确认|检查|复查|核对|查看|看看|看下|回归|验证|测试|发布|上线|部署|下载|安装|更新|修改|修复|优化|调整|回复|通知|反馈|跟进|同步|提交|合并|安排|准备|提供|给出|显示|使用",
  "正式|生产|线上|环境|版本|流程|问题|功能|结果|情况|方案|时间|内容|信息|进度|原因|计划|需求|任务|项目|文件|用户",
  "今天|明天|后天|昨天|上午|中午|下午|晚上|下班|本周|这周|下周|周[一二三四五六日天]|月底|目前|现在|当前|之前|之后|以后|已经|尚未|最近",
  "一下|一遍|一样|一个|一起|什么|怎么|可以|需要|是否|如果|因为|所以|然后|但是|不过|还是|还有|帮忙|麻烦|直接|应该|可能|没有",
  "[的了着吗呢吧啊哦嗯我你他她它们这那是在和与或把被给请也都就还已未没不到]"
].join("|"), "gu");
const COMMON_LATIN = new Set(("the and for but not you your our his her its they them this that these those with from into about are was were been being "
  + "has have had does did will would can could should may might please thanks yes now today tomorrow yesterday week again still already once when then than what how why who "
  + "check confirm continue finish finished done ready test testing tested release released deploy deployed build version production staging dev app issue fix fixed update updated "
  + "work works working send sent get got need needs let know see look http https www com").split(" "));
/** 单号、会话编号、错误码这类写法（pay-1024、sess_c052af、#1232）：一样就是在说同一个东西。 */
const EXACT_ID = /^(?=.*[a-z])(?:.+_.+|[a-z]+-\d{3,}|(?=(?:.*\d){3}).{8,})$|^#\d{3,}$/;

/** 重合的一段话至少要有这么多「实字」才算一个说法；一个英文词按两个字算。 */
const PHRASE_WEIGHT = 3;
/** 重合的说法加起来够这么多实字，才当成在说同一件事。 */
const SAME_TOPIC_WEIGHT = 5;

type Unit = { key: string; weight: number };

/** 按标点断开，每段拆成单个汉字和英文词；常用词留在原位但不算分，前后的字仍能连成一段。 */
function phrases(text: string): Unit[][] {
  return text.toLowerCase().split(/[^\p{Script=Han}a-z0-9_# -]+/u).map((part) =>
    (part.match(/\p{Script=Han}+|#?[a-z0-9]+(?:[-_]+[a-z0-9]+)*/gu) ?? []).flatMap((word): Unit[] => {
      if (!/\p{Script=Han}/u.test(word)) {
        return [{ key: word, weight: EXACT_ID.test(word) ? SAME_TOPIC_WEIGHT : /^[\d#-]+$/.test(word) || word.length < 3 || COMMON_LATIN.has(word) ? 0 : 2 }];
      }
      const common = new Set([...word.matchAll(COMMON_HAN)].flatMap((hit) => Array.from(hit[0], (_, offset) => hit.index + offset)));
      return Array.from(word, (key, index) => ({ key, weight: common.has(index) ? 0 : 1 }));
    }));
}

const weigh = (units: Unit[]): number => units.reduce((total, unit) => total + unit.weight, 0);
const joined = (units: Unit[]): string => `|${units.map((unit) => unit.key).join("|")}|`;

/**
 * 两段话是不是在说同一件事：只看连着重合的说法有多具体，不数零散的字词。每处重合只算一次。
 * 只重合了四个实字时（多半是「支付日志」这种两个词的组合），要正好就是所等的全部内容才算。
 */
function sameTopic(topic: string, text: string): boolean {
  const waiting = phrases(topic);
  let rest = phrases(text).map(joined).join("\n");
  let shared = 0;
  for (const units of waiting) {
    for (let start = 0; start < units.length;) {
      let end = start;
      while (end < units.length && rest.includes(joined(units.slice(start, end + 1)))) end++;
      const phrase = units.slice(start, end);
      if (weigh(phrase) < PHRASE_WEIGHT) { start++; continue; }
      shared += weigh(phrase);
      rest = rest.replace(joined(phrase), "|\n|");
      start = end;
    }
  }
  return shared >= SAME_TOPIC_WEIGHT || (shared === SAME_TOPIC_WEIGHT - 1 && shared === weigh(waiting.flat()));
}

/**
 * 分拣模型没指认事项、也没有引用时，看这条消息是不是在答我们等他的那件事。宁可认不出：模型已经看得到等这个人的事
 * （matterTriage.ts 的 matterCandidates），漏了照常分拣；认错会把旧事翻出来，还让旧草稿作废。不止一件对得上就都不选。
 */
export function matchWaitingMatter(db: RunnerDatabase, source: string, sender: string, text: string): number | null {
  if (!sender) return null;
  const candidates = db.sqlite.query<{ id: number; waiting_topic: string }, [string]>(`
    select id, waiting_topic from matters
    where status = 'waiting_others' and merged_into = 0 and waiting_person_key = ? and waiting_topic <> ''
    order by updated_at desc limit 30
  `).all(`${source}:${sender}`).filter((row) => sameTopic(row.waiting_topic, text));
  return candidates.length === 1 ? candidates[0]!.id : null;
}

/** 叫停多久之内，同一个人在同一个会话里又说起这件事，还算那件事的补充。再久的当成新的事，不替主人挡掉。 */
const STOPPED_COMMITMENT_MS = 7 * 86_400_000;

/**
 * 漏标事项且没有引用时，看这条消息是不是在补充主人已经叫停的事。只认同一会话、同一个人、主题具体重合的唯一一件：
 * - 对方托的事（direct_task）：比他当初那句原话；
 * - 对方答应的事（commitment，2026-12-23 #396）：比等他的那个主题，而且他在这个会话里说过的话确实挂在这件事上。
 */
export function matchStoppedQuery(db: RunnerDatabase, chatId: number, eventIds: number[], now = new Date()): number | null {
  if (!eventIds.length) return null;
  const messages = db.sqlite.query<{ sender_key: string; content: string }, [number, string]>(`
    select sender_key, content from external_events where inbox_chat_id=? and id in (select value from json_each(?)) and is_self=0
  `).all(chatId, JSON.stringify(eventIds));
  const sender = messages[0]?.sender_key;
  if (!sender || messages.some(message => message.sender_key !== sender)) return null;
  const candidates = db.sqlite.query<{ id: number; content: string }, [number, string, string]>(`
    select id, content from (
      select m.id, e.content, m.updated_at from matters m join external_events e on m.origin_ref='external_event:' || e.id
      where e.inbox_chat_id=?1 and e.sender_key=?2 and m.origin_kind='direct_task' and m.merged_into=0 and ${OWNER_STOPPED_SQL}
      union all
      select m.id, case when m.waiting_topic <> '' then m.waiting_topic else m.title end, m.updated_at from matters m
      where m.origin_kind='commitment' and m.merged_into=0 and m.closed_at >= ?3 and ${OWNER_STOPPED_SQL}
        and exists (select 1 from matter_links l join external_events e on l.entity_type='external_event' and l.entity_id=cast(e.id as text)
          where l.matter_id=m.id and e.inbox_chat_id=?1 and e.sender_key=?2 and e.is_self=0)
    ) order by updated_at desc limit 30
  `).all(chatId, sender, new Date(now.getTime() - STOPPED_COMMITMENT_MS).toISOString()).filter(row => messages.some(message => sameTopic(row.content, message.content)));
  return candidates.length === 1 ? candidates[0]!.id : null;
}

export function isWaitedSender(db: RunnerDatabase, matterId: number, eventId: number): boolean {
  const matter = getMatter(db, matterId);
  if (matter?.status !== "waiting_others" || !matter.waiting_person_key) return false;
  return Boolean(db.sqlite.query(
    "select 1 from external_events where id = ? and is_self = 0 and source || ':' || sender_key = ?"
  ).get(eventId, matter.waiting_person_key));
}

/** 这条消息是不是我们在等的那个人来了话。没记下在等谁的，看最初说这件事的是不是他。 */
export function isAwaitedArrival(db: RunnerDatabase, matterId: number, eventId: number): boolean {
  if (isWaitedSender(db, matterId, eventId)) return true;
  const matter = getMatter(db, resolveMatterId(db, matterId));
  return matter?.status === "waiting_others" && !matter.waiting_person_key && Boolean(db.sqlite.query(`
    select 1 from external_events e join matter_intents i on i.requester = e.source || ':' || e.sender_key
    where e.id = ? and e.is_self = 0 and i.matter_id = ? and i.kind = 'original' limit 1
  `).get(eventId, matter.id));
}

export function recordWaitedReply(
  db: RunnerDatabase, matterId: number, eventId: number, text: string, now?: Date, options?: { needsDecision?: boolean }
): void {
  const result = appendMatterEvent(db, {
    matterId, kind: "waited_reply", dedupeKey: `waited_reply:${matterId}:${eventId}`, needsDecision: options?.needsDecision ?? true,
    payload: { event_id: eventId, text: text.slice(0, 500) }, now
  });
  if (result.inserted) setMatterStatus(db, matterId, "in_progress", now);
}
