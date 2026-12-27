import { chinese } from "./words.ts";
import type { Store } from "./db.ts";
import { type Cause, fits, type GrantSpec, ONE_COMMAND } from "./gateRows.ts";
import type { Mail } from "./inbox.ts";
import { Refused, type Turn } from "./turn.ts";

const alarm = "self:闹钟";

/** 只在起草时查名字。以后即使改名、出现同名的人，也只认卡上确认过的账号。 */
export function bindSenders(store: Store, spec: GrantSpec, simulated: boolean): GrantSpec {
  const people = spec.who.map(ref => {
    if (ref === "闹钟") return { name: ref, sender: alarm };
    const id = /^#(\d+)$/.exec(ref)?.[1];
    const rows = store.all<Mail>(`select distinct name, sender from inbox where who in ('other','ai') and ${id ? "id" : "name"}=? limit 2`, id ?? ref);
    // 虚构世界的人物可以在第一次来信之前就安排好，和真实账号分开。
    if (simulated && !id && !rows.length) return { name: ref, sender: `fake:${ref}` };
    if (rows.length !== 1 || !rows[0].sender) throw new Refused(`认不准“${ref}”是哪个账号，请用带账号的来信编号，例如 #12`);
    return { name: rows[0].name, sender: rows[0].sender };
  });
  return { ...spec, who: people.map(one => one.name), accounts: people.map(one => one.sender) };
}

export function senderMatches(spec: GrantSpec, turn: Pick<Turn, "from" | "name" | "mails">): boolean {
  if (turn.from === "self") return turn.name === "闹钟" && spec.who.includes("闹钟");
  if (turn.from !== "other" && turn.from !== "ai") return false;
  const sender = turn.mails[0]?.sender;
  return !!sender && sender !== alarm && Array.isArray(spec.accounts) && spec.accounts.includes(sender)
    && turn.mails.every(mail => mail.who === turn.from && mail.sender === sender);
}

/** 重启前已进入倒计时的动作也要核对。旧来信和旧授权没记下账号的，退回确认。 */
export function stillBound(store: Store, spec: GrantSpec, cause: Cause): boolean {
  if (cause.from === "self") return cause.name === "闹钟" && spec.who.includes("闹钟");
  if (cause.from !== "other" && cause.from !== "ai") return false;
  const mails = store.all<Mail>("select who, sender from inbox where id in (select value from json_each(?))", JSON.stringify(cause.mails));
  return mails.length === cause.mails.length && senderMatches(spec, { from: cause.from, name: cause.name, mails });
}

export function grantPeople(spec: GrantSpec, t = chinese): string {
  return spec.who.map((name, i) => {
    const id = spec.accounts?.[i];
    if (!id) return name === "闹钟" ? t("闹钟") : t("{0}（账号未核实，不能自动执行）", name);
    if (id === alarm) return t("闹钟");
    if (id.startsWith("fake:")) return name;
    return `${name}（${id.replace(/^dingtalk:/, t("钉钉") + " ").replace(/^feishu-user:/, t("飞书") + " ")}）`;
  }).join(t("、"));
}

/** strict 是命令这样的参数：新样子里多接了一条命令，不算收紧。 */
export function tighter(old: GrantSpec, next: GrantSpec, strict: string[] = []): boolean {
  return old.action === next.action && Array.isArray(old.accounts) && !!next.accounts?.every(id => old.accounts!.includes(id)) && Object.entries(next.args).every(([key, pattern]) => fits(old.args[key] ?? "", pattern, strict.includes(key) ? ONE_COMMAND : undefined))
    && old.period === next.period && next.times <= old.times && next.until <= old.until && (next.amount_max ?? 0) <= (old.amount_max ?? 0) && (next.amount_total ?? 0) <= (old.amount_total ?? 0);
}
