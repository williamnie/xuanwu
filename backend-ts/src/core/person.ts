import type { Core } from "./core.ts";
import { fromGmail, type Turn } from "./turn.ts";
import { trustedMail, visibleMemory } from "./knowledge/provenance.ts";
import { todoLine } from "./view.ts";

const FACTS = 5, TODOS = 5;
const clip = (text: string, max: number) => { const flat = text.replace(/\s+/g, " ").trim(); return flat.length > max ? `${flat.slice(0, max)}…` : flat; };

/** 一段字里有没有提到这个人。钉钉名常是“孟浩 Meng Hao”，名片上多半只写其中一段；英文按整个词对。 */
export function namesOf(name: string): (text: string) => boolean {
  // 重名的另一个、没核实是谁的，名字后面带着括号：不能把别人的事安到他头上。
  if (/[（(]/.test(name)) return () => false;
  const parts = [name, ...name.split(/\s+/)].map(part => part.trim().toLowerCase()).filter(part => part.length >= (/^[\x00-\x7f]*$/.test(part) ? 3 : 2));
  return text => {
    const flat = text.toLowerCase();
    return parts.some(part => /^[\x00-\x7f]*$/.test(part) ? new RegExp(`(?<![a-z0-9])${part.replace(/[^a-z0-9]/g, "\\$&")}(?![a-z0-9])`).test(flat) : flat.includes(part));
  };
}

/** 来信的是谁：各个插件知道的、记过的、跟他没办完的。只摆事实，怎么用由它判断。 */
export function personLines(core: Core, turn: Turn): string[] {
  const mail = turn.from === "other" ? trustedMail(core, turn).find(one => one.who === "other" && one.sender) : undefined;
  // 邮件的发件人名字谁都能写，不拿来对人。
  if (!mail || fromGmail(mail)) return [];
  const duplicate = core.store.get("select 1 from inbox where who='other' and name=? and channel=? and sender is not null and sender<>? limit 1", mail.name, mail.channel, mail.sender!);
  const named = duplicate ? () => false : namesOf(mail.name);
  const rows = [
    ...core.packages.flatMap(pack => pack.person?.({ sender: mail.sender!, named }) ?? []),
    ...core.memory.list("fact").filter(row => named(row.text) && visibleMemory(core.store, row, mail)).slice(0, FACTS).map(row => `按名字找到的线索，身份待核实 M${row.id}：${clip(row.text, 200)}`),
    ...core.store.all("select * from todos where state='open' order by updated_at desc")
      .filter(row => [row.by_name, row.title, row.want, row.known, row.next_text].some(text => typeof text === "string" && named(text)))
      .slice(0, TODOS).map(row => `没办完的 ${clip(todoLine(core, row, false), 200)}`),
  ];
  return rows.length ? [`来信的人：${mail.name}`, ...rows.map(row => `  ${row}`)] : [];
}
