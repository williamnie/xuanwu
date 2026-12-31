/** 从原话里分清要上哪、不许上哪。派活的范围和事后核实上线用同一份，免得两边理解不一样。 */
type Env = "prod" | "stage" | "dev" | "test" | "qa" | "uat";
interface Ban { envs: Set<Env>; /** “dev 以外的都不许”。 */ except: boolean }

export const NO = "(?:(?<![特分级类识区个性])别|不要|不用|无需|禁止|不允许|不许|暂不|不)(?:自行|自动|直接)?\\s*";
const LATIN = "(?<![\\w/-])(?:production|prod|live|staging|stage|preprod|development|dev|testing|test|qa|uat)(?![\\w-])(?:\\s*环境)?";
const NAME = `(?:生产|线上|正式|测试|开发|预发)(?:环境|站)?|${LATIN}`;
const LIST = `(?:${NAME})(?:\\s*(?:和|与|及|或|、|/)?\\s*(?:${NAME}))*`;
const VERB = "(?:部署|上线|发布|发版|deploy|release)";
const TO = "\\s*(?:到|至|进|to(?=\\s))?\\s*";
/** 要上哪：动词后面紧跟环境名。单说“上”“发”的，只认英文名和写全的环境，免得把“加上测试”当成目标。 */
const GOAL = `(?:${VERB}(?:\\s*(?:到|至|进|to\\s)\\s*|\\s*(?=[a-z]|..(?:环境|站)|正式))|(?:^|[^加补跟赶以])(?:上|发)(?:到|至)\\s*|(?:^|[\\s先只仅再就后请])(?:上|发)\\s*(?=[a-z]|..环境|正式))(${LIST})`;
const TARGET = new RegExp(`${GOAL}(?!\\s*(?:分支|的))`, "i");
/** 顺带提到的：写全的环境名，或“生产也上线”这样放在动词前面的。 */
const MENTION = new RegExp(`(?:生产|线上|正式|测试|开发|预发)(?:环境|站)|${LATIN}|(?:生产|线上|正式|测试|开发|预发)(?=(?:也|都|再|一起|同时|先)*\\s*(?:${VERB}|上|发))`, "gi");
/** “上生产”“部署测试”这种省了字的。可能在说别的，不能当成主人说清了目标，只用来看有没有对不上。 */
const SHORT = new RegExp(`(?:${VERB}|(?<![加补跟赶以])上|发|推|切|同步|更新)(?:了|一下|下)?\\s*(?:到|至|上)?\\s*(${LIST})`, "gi");
/** 后面还跟着东西的，像“部署测试脚本”，说的是那个东西。 */
const ENDS = /^(?:$|[\s、和与及并再后了吧时也]|然后)/;
/** 说了要上，却没说上哪，或者地方认不出来。 */
const BARE = new RegExp(`${VERB}(?:了|吧|一下|一次|一遍)*\\s*$|${VERB}\\s*(?:到|至|进)`, "i");
const PAST = /(?:上次|上回|之前|以前|昨天|刚才|已经|失败|报错)/;
const BAN = new RegExp(`${NO}${VERB}`, "gi");
const AFTER = new RegExp(`^${TO}(${LIST})\\s*(以外|之外)?`, "i");
const BEFORE = new RegExp(`(${LIST})\\s*(以外|之外|外)?(?:的(?:环境)?)?(?:先|也|都|就|暂时)*$`, "i");
/** 没说动词的禁令，像“dev 也不要”“别动正式站”。只用来看有没有和目标打架。 */
const LOOSE = new RegExp(`(${LIST})\\s*(?:也|都|先|就)*(?:不要|别|不行|不许|禁止)(?:动|碰|上|发)?\\s*$|(?:不要|(?<![特分级类识区个性])别|不许|禁止)\\s*(?:动|碰|上|发)?\\s*(${LIST})\\s*$`, "i");
const CARD = /\n\n项目 [^\n]+ 的名片，只是参考/;

const clauses = (words: string) => words.split(/[，。；！,;!\n]/);
const envOf = (name: string): Env => /生产|线上|正式|^prod|^live/i.test(name) ? "prod" : /预发|^stag|^pre/i.test(name) ? "stage" : /开发|^dev/i.test(name) ? "dev" : /^qa/i.test(name) ? "qa" : /^uat/i.test(name) ? "uat" : "test";
const envsOf = (list: string) => new Set([...list.matchAll(new RegExp(NAME, "gi"))].map(match => envOf(match[0])));

export function releaseWords(words: string) {
  const wanted = new Set<Env>(), goals = new Set<Env>(), mentioned = new Set<Env>(), bans: Ban[] = [], loose: Ban[] = [], said: string[] = [];
  let blanket = false, bare = false, unknown = false;
  /** 肯定的一段。以前的事、分支名、“部署到生产的脚本”不算目标，但提到了禁止的环境就不敢上。 */
  const positive = (text: string) => {
    let left = text;
    for (const match of text.matchAll(new RegExp(GOAL, "gi"))) {
      const clear = !PAST.test(text) && TARGET.exec(match[0] + text.slice(match.index + match[0].length))?.[1] === match[1];
      for (const env of envsOf(match[1])) { goals.add(env); if (clear) wanted.add(env); }
      left = left.replace(match[0], " ");
    }
    for (const match of text.matchAll(SHORT)) {
      const envs = envsOf(match[1]);
      if (envs.has("prod") || ENDS.test(text.slice(match.index + match[0].length))) for (const env of envs) goals.add(env);
    }
    const place = new RegExp(`${VERB}\\s*(?:到|至|进)`, "i").test(left);
    unknown ||= place;
    bare ||= !place && BARE.test(left);
    if (new RegExp(`${VERB}|上|发(?![现生])`, "i").test(text)) for (const match of text.matchAll(MENTION)) mentioned.add(envOf(match[0]));
    return left !== text;
  };
  for (const clause of clauses(words)) {
    const nos = [...clause.matchAll(BAN)];
    const first = nos.length ? clause.slice(0, nos[0].index) : clause;
    const free = !nos.length && LOOSE.exec(clause);
    if (free) loose.push({ envs: envsOf(free[1] ?? free[2]), except: false });
    const goal = !free && positive(first);
    if (goal || nos.length || free) said.push(clause.trim());
    nos.forEach((no, i) => {
      const rest = clause.slice(no.index + no[0].length, nos[i + 1]?.index), after = AFTER.exec(rest);
      const named = after ?? (goal || i ? null : BEFORE.exec(first));
      if (named) bans.push({ envs: envsOf(named[1]), except: !!named[2] });
      // “不要发布重复的公告”说的是别的东西，不是这次上线。
      else if (/^(?:$|[\s：、.:]|代码|改动|分支|到|至)/.test(rest)) blanket = true;
      if (after) positive(rest.slice(after[0].length));
    });
  }
  return { wanted, goals, mentioned, bans, loose, blanket, unknown, bare, said };
}

const hits = (bans: Ban[], envs: Iterable<Env>) => bans.some(ban => [...envs].some(env => ban.envs.has(env) !== ban.except));

/** 点名了环境的禁令只拦那个环境，但要上哪得说得清；模型写的任务只能收窄，不能替主人说清。理不清的都不上线。 */
export function forbidsDeploy(owner: string, task: string): boolean {
  const said = releaseWords(owner), given = releaseWords(task), both = [said, given];
  if (both.some(one => one.blanket)) return true;
  const bans = both.flatMap(one => one.bans), wanted = new Set(both.flatMap(one => [...one.wanted]));
  // “上 dev 再上线”：后一个多半是正式环境。
  if (bans.length && both.some(one => one.unknown || one.bare && one.goals.size)) return true;
  if (said.bans.length && !said.wanted.size) return true;
  const clear = said.bans.length ? said.wanted : wanted;
  if (bans.length && both.some(one => [...one.goals].some(env => !clear.has(env)))) return true;
  return given.bans.length > 0 && !wanted.size || bans.length > 0 && hits([...bans, ...both.flatMap(one => one.loose)], both.flatMap(one => [...one.goals, ...one.mentioned]));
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
    return TARGET.test(yes) ? [yes] : [];
  });
}
