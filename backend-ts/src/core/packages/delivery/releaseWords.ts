/** 从原话里分清要上哪、不许上哪。派活的范围和事后核实上线用同一份，免得两边理解不一样。 */
type Env = "prod" | "stage" | "dev" | "test";
interface Ban { envs: Set<Env>; /** “dev 以外的都不许”。 */ except: boolean }

export const NO = "(?:(?<![特分级类识区个性])别|不要|不用|无需|禁止|不允许|不许|暂不|不)(?:自行|自动|直接)?\\s*";
const NAME = "(?:生产|线上|正式|测试|开发|预发)(?:环境|站)?|(?:production|prod|live|staging|stage|preprod|development|dev|testing|test|qa|uat)(?![\\w-])(?:\\s*环境)?";
const LIST = `(?:${NAME})(?:\\s*(?:和|与|及|或|、|/)?\\s*(?:${NAME}))*`;
const VERB = "(?:部署|上线|发布|发版|deploy|release)";
const TO = "\\s*(?:到|至|进|to(?=\\s))?\\s*";
/** 要上哪：动词后面紧跟环境名。单说“上”“发”的，只认英文名和写全的环境，免得把“加上测试”当成目标。 */
const GOAL = new RegExp(`(?:${VERB}(?:\\s*(?:到|至|进|to\\s)\\s*|\\s*(?=[a-z]|..(?:环境|站)|正式))|(?:^|[^加补跟赶以])(?:上|发)(?:到|至)\\s*|(?:^|[\\s先只仅再就后请])(?:上|发)\\s*(?=[a-z]|..环境|正式))(${LIST})(?!\\s*(?:分支|的))`, "i");
const CARD = /\n\n项目 [^\n]+ 的名片，只是参考/;
const PAST = /(?:上次|上回|之前|以前|昨天|刚才|已经|失败|报错)/;
const BAN = new RegExp(`${NO}${VERB}`, "i");
const AFTER = new RegExp(`^${TO}(${LIST})\\s*(以外|之外)?`, "i");
const BEFORE = new RegExp(`(${LIST})\\s*(以外|之外|外)?(?:的(?:环境)?)?(?:先|也|都|就|暂时)*$`, "i");

const clauses = (words: string) => words.split(/[，。；！,;!\n]/);
const envOf = (name: string): Env => /生产|线上|正式|^prod|^live/i.test(name) ? "prod" : /预发|^stag|^pre/i.test(name) ? "stage" : /开发|^dev/i.test(name) ? "dev" : "test";
const envsOf = (list: string) => new Set([...list.matchAll(new RegExp(NAME, "gi"))].map(match => envOf(match[0])));

export function releaseWords(words: string) {
  const wanted = new Set<Env>(), bans: Ban[] = [], said: string[] = [];
  let blanket = false;
  for (const clause of clauses(words)) {
    const no = BAN.exec(clause), yes = no ? clause.slice(0, no.index) : clause;
    const goal = PAST.test(yes) ? null : GOAL.exec(yes);
    if (goal) for (const env of envsOf(goal[1])) wanted.add(env);
    if (goal || no) said.push(clause.trim());
    if (!no) continue;
    const rest = clause.slice(no.index + no[0].length), named = AFTER.exec(rest) ?? (goal ? null : BEFORE.exec(yes));
    if (named) bans.push({ envs: envsOf(named[1]), except: !!named[2] });
    // “不要发布重复的公告”说的是别的东西，不是这次上线。
    else if (/^(?:$|[\s：、.:]|代码|改动|分支|到|至)/.test(rest)) blanket = true;
  }
  return { wanted, bans, blanket, said };
}

const hits = (bans: Ban[], wanted: Set<Env>) => bans.some(ban => [...wanted].some(env => ban.envs.has(env) !== ban.except));

/** 点名了环境的禁令只拦那个环境，但要上哪得说得清；模型写的任务只能收窄，不能替主人说清。 */
export function forbidsDeploy(owner: string, task: string): boolean {
  const said = releaseWords(owner), given = releaseWords(task);
  if (said.blanket || given.blanket) return true;
  const all = new Set([...said.wanted, ...given.wanted]);
  if (said.bans.length && (!said.wanted.size || [...given.wanted].some(env => !said.wanted.has(env)))) return true;
  return given.bans.length > 0 && !all.size || hits([...said.bans, ...given.bans], all);
}

/** 主人限了环境，任务里没写全的补上。放在验收标准和项目名片前面，不会被当成一条验收或参考资料。 */
export function withOwnerLimits(task: string, owner: string): string {
  const said = releaseWords(owner), given = releaseWords(task.split(CARD, 1)[0]);
  if (!said.bans.length || said.said.every(clause => given.said.includes(clause))) return task;
  const at = /\n+(?:#+\s*验收|项目 [^\n]+ 的名片，只是参考)/.exec(task)?.index ?? task.length;
  return `${task.slice(0, at).trimEnd()}\n\n主人限定的上线范围，${said.said.join("，")}${task.slice(at)}`;
}

/** 核实上线时只看肯定的话。半句肯定半句禁止的，留下写明目标的前半句。 */
export function allowedClauses(words: string): string[] {
  return clauses(words).flatMap(clause => {
    const no = /不要|不动|禁止|(?<![特分级类识区个性])别|不得|不发|不准|不许|不允许|不用|无需|不部署|不上线|暂不/.exec(clause);
    if (!no) return [clause];
    const yes = clause.slice(0, no.index);
    return GOAL.test(yes) ? [yes] : [];
  });
}
