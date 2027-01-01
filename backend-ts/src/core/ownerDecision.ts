import { announced, announcedKey } from "./packages/issues/diagnosis.ts";
import type { Core } from "./core.ts";
import { businessHeld } from "./collaboration/commands.ts";
import { subjectVersion } from "./subjects.ts";
import { Refused } from "./turn.ts";

type Scope = NonNullable<ReturnType<Core["issueReports"]["question"]>>;
type Binding = { key: string; todo: number; rev: number; questionRev: number; issue?: Scope; basis?: string; content: string };
interface Question {
  id: number; rev: number; question_rev: number; question_choices: string; next_text: string | null;
}
const link = (todo: number, revision: number) => `owner-question:${todo}:${revision}`;
const fingerprint = (row: Question) => subjectVersion([row.id, row.rev, row.question_rev, row.next_text, row.question_choices]);
const stale = () => new Refused("原任务或问题已经变了，这个选择失效，请核实最新情况");

function read(core: Core, todo: number, revision: number): Binding | undefined {
  const row = core.store.get<{ status: string }>("select status from journal where kind='mark' and text=? order by id desc limit 1", link(todo, revision));
  return row && JSON.parse(row.status) as Binding;
}

/** 兼容旧写端改题后只抬高 question_rev、没有留下新版归属的记录。不能退回普通问题继续答。 */
export function hasBoardQuestion(core: Core, todo: number): boolean {
  return !!core.store.get(`select 1 from journal where kind='mark' and text glob ?
    and json_valid(status) and json_type(status,'$.issue')='object' limit 1`, `owner-question:${todo}:*`);
}

/** 展示只读已绑定的关系。不能用问题文字、同名项目或最近一条会话猜卡号。 */
export function boundIssue(core: Core, todo: number, questionRev: number) {
  const saved = read(core, todo, questionRev);
  return saved?.issue && !outdated(core, saved) ? saved.issue.id : undefined;
}

function outdated(core: Core, saved: Binding) {
  if (!saved.issue) return false;
  try {
    return currentBasis(core, saved.issue, true) !== saved.basis;
  } catch (error) {
    if (error instanceof Refused) return true;
    throw error;
  }
}

export function isStaleQuestion(core: Core, todo: number, questionRev: number) {
  const saved = read(core, todo, questionRev);
  return saved ? outdated(core, saved) : hasBoardQuestion(core, todo);
}

/** 去重按问题和授权差异，生效另查当前卡和实际交付。更新时间不改变问题本身。 */
function currentBasis(core: Core, issue: Scope, peek = false) {
  const card = peek ? core.packages.find(pack => pack.peekIssue)?.peekIssue?.(issue.id)
    : core.packages.find(pack => pack.reportIssue)?.reportIssue?.(issue.id);
  if (!card || card.rev !== issue.rev || !card.job || ["cancelled", "triage", "queued"].includes(card.status) ||
      card.nodded !== null && card.nodded !== issue.rev) throw stale();
  const job = Number(card.job.slice(1)), change = core.changes?.forJob(job);
  if (businessHeld(core, job) || card.deliveryId && (!change || change.deliveryId !== card.deliveryId) ||
      change?.issue && (change.issue.rev !== issue.rev || change.issue.id !== issue.id || change.issue.act !== card.act)) throw stale();
  const scope = subjectVersion(["issue", card.id, card.rev, card.machine, card.project, card.then, card.todo]);
  if (scope !== issue.scope) throw stale();
  return subjectVersion([scope, card.act, card.job, card.deliveryId, card.status, change?.version, change?.candidateId]);
}

export function checkQuestion(core: Core, key: string, issue?: Scope): boolean {
  if (!key.startsWith("owner-choice:")) throw new Refused("缺少本次问题的来源");
  if (issue) currentBasis(core, issue);
  if (issue?.stopped && announced(core, issue.stopped)) return false;
  return !core.store.get("select 1 from journal where kind='mark' and text=? limit 1", key);
}

/** 调用方与建待办、写消息共用同一事务。旧问题即使已经取消或回答，也不能重放成一张新卡。 */
export function bindQuestion(core: Core, key: string, todo: number, issue?: Scope) {
  const row = core.store.get<Question>(`select id,rev,question_rev,question_choices,next_text from todos
    where id=? and state='open' and next_kind='ask_owner'`, todo);
  if (!row || !row.next_text || read(core, todo, row.question_rev) || !checkQuestion(core, key, issue)) throw stale();
  const data: Binding = { key, todo, rev: row.rev, questionRev: row.question_rev, issue,
    basis: issue && currentBasis(core, issue), content: fingerprint(row) };
  const handle = link(todo, row.question_rev);
  if (issue?.stopped) core.journal.add("mark", { text: announcedKey(issue.stopped), status: handle });
  core.journal.add("mark", { text: key, status: handle });
  core.journal.add("mark", { text: handle, status: JSON.stringify(data) });
}

/** 原问题与选择同主人答复一起落库。答案仍走原信箱和 Gate，不能充当新授权。 */
export function answerContext(core: Core, row: Question) {
  const saved = read(core, row.id, row.question_rev);
  if (!saved) {
    if (hasBoardQuestion(core, row.id)) throw stale();
    return "";
  }
  if (saved.content !== fingerprint(row) || saved.issue && currentBasis(core, saved.issue) !== saved.basis) throw stale();
  const options = JSON.parse(row.question_choices) as string[];
  const ref = saved.issue ? `Issue #${saved.issue.id} 第 ${saved.issue.rev} 版。仅适用于本次问题，不含推送、部署或发信许可。\n` : "";
  return "\n" + ref + "当时的选项（仅供核对）：" + JSON.stringify(options);
}

const plain = (text: string) => text.trim().replace(/\s+/g, " ").replace(/[。.？?！!]+$/, "");

/** 同一来源、同一问法、同一组选项，只是漏写了主题，仍是同一道题。主题都写了而且不同，才是两道。 */
export function sameQuestion(core: Core, scope: unknown, text: string, choices: string[], about?: string) {
  const key = (topic: unknown) => "owner-asked:" + subjectVersion([scope, plain(text), [...choices].sort(), topic]);
  const topic = about?.trim(), own = key(topic ? { topic } : "none"), any = key("any");
  const seen = (one: string) => !!core.store.get("select 1 from journal where kind='mark' and text=? limit 1", one);
  return {
    asked: topic ? seen(own) || seen(key("none")) : seen(any),
    remember() { for (const text of [own, any]) core.journal.add("mark", { text }); },
  };
}

/** 同一来源的同一句话只说一遍。内容变了、来源不同、从“留着汇报”改成现在说，都照说。 */
export function sameWords(core: Core, scope: unknown, text: string, later: boolean) {
  const mark = "owner-told:" + subjectVersion([scope, plain(text), later]);
  return {
    told: !!core.store.get("select 1 from journal where kind='mark' and text=? limit 1", mark),
    remember(turn: number, source?: number) { core.journal.add("mark", { text: mark, turn, status: source === undefined ? undefined : "E" + source }); },
  };
}

/** 有明确主题时允许换措辞。旧调用没有主题，只能按原问题核对，不能靠相同选项合并两项授权。 */
export function ownerChoiceKey(scope: unknown, text: string, choices: string[], about?: string) {
  const topic = about?.trim() || { question: text.trim().replace(/\s+/g, " ").replace(/[？?。！!]+$/, "") };
  return "owner-choice:" + subjectVersion([scope, topic, [...choices].sort()]);
}
