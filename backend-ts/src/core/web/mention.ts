/// <reference lib="dom" />
import { t, localize } from "./i18n.ts";
import { note, tag } from "./dom.ts";

/** 光标前面正在打的 @。前面紧挨着字母数字的不算，那是邮箱。 */
export function mentionAt(text: string, caret: number): { word: string; put(id: string): { text: string; caret: number } } | undefined {
  const found = /(?:^|[^A-Za-z0-9._%+-])@([\p{L}\p{N}_-]*)$/u.exec(text.slice(0, caret));
  if (!found) return undefined;
  const from = caret - found[1].length;
  return { word: found[1], put(id) {
    const rest = text.slice(caret);
    return { text: `${text.slice(0, from)}${id} ${rest.replace(/^ /, "")}`, caret: from + id.length + 1 };
  } };
}
/** 玄武答的名单。老的没有项目这一栏。 */
export interface Mentions { agents?: Array<{ id: string; name: string; problem: string | null }>; projects?: Array<{ id: string; aliases: string[]; note: string }> }
export interface Option { id: string; name: string; /** 打这些也找得到。 */ also: string[]; project: boolean; /** 现在用不了。 */ off: boolean; note: string }
/** AI 在前，项目在后。用不了的 AI 只变灰，点了名玄武会说为什么。 */
export const optionsOf = ({ agents = [], projects = [] }: Mentions): Option[] => [
  ...agents.map(({ id, name, problem }) => ({ id, name, also: [], project: false, off: !!problem, note: "" })),
  ...projects.map(({ id, aliases, note }) => ({ id, name: id, also: aliases, project: true, off: false, note: t("projectNote", note) })),
];
/** 编号、名字、别名的开头对得上的。 */
export const pick = <T extends { id: string; name: string; also: string[] }>(all: T[], word: string): T[] => all.filter(one => [one.id, one.name, ...one.also].some(name => name.toLowerCase().startsWith(word.toLowerCase())));

/** 输入框上面弹出来的名单。key 先问它要不要这个键。 */
export function mentionMenu(input: HTMLTextAreaElement): { root: HTMLElement; key(event: KeyboardEvent): boolean } {
  const root = tag("div", "lab-mention", { role: "listbox", id: "lab-mention" });
  root.hidden = true;
  let all: Option[] = [], shown: Option[] = [], chosen = 0, asked = false;
  let source: Mentions = {};
  localize(() => { root.ariaLabel = t("mention"); all = optionsOf(source); });
  function close(): void { root.hidden = true; input.setAttribute("aria-expanded", "false"); input.removeAttribute("aria-activedescendant"); }
  function choose(one: Option): void {
    const next = mentionAt(input.value, input.selectionStart)?.put(one.id);
    if (next) { input.value = next.text; input.setSelectionRange(next.caret, next.caret); }
    close();
    input.dispatchEvent(new Event("input"));
  }
  function paint(): void {
    const at = mentionAt(input.value, input.selectionStart);
    shown = at ? pick(all, at.word) : [];
    if (!shown.length) return close();
    chosen = Math.min(chosen, shown.length - 1);
    root.replaceChildren(...shown.map((one, i) => {
      const row = tag("div", "lab-mention-row", { role: "option", id: `lab-mention-${i}`, "aria-selected": String(i === chosen), "aria-disabled": String(one.off) },
        tag("strong", "", {}, one.name), one.project ? null : tag("code", "", {}, `@${one.id}`), one.note ? note([one.note, one.also.length && t("aliases", one.also.join(t("listSeparator")))].filter(Boolean).join(t("comma"))) : null);
      row.onpointerdown = event => { event.preventDefault(); choose(one); };
      return row;
    }));
    root.hidden = false;
    input.setAttribute("aria-expanded", "true");
    input.setAttribute("aria-activedescendant", `lab-mention-${chosen}`);
    root.children[chosen].scrollIntoView({ block: "nearest" });
  }
  input.oninput = () => {
    const open = !!mentionAt(input.value, input.selectionStart);
    // 每次重新打 @ 都问一遍，刚装上、刚登记的也看得到。
    if (open && !asked) void fetch("/api/agents").then(answer => answer.json()).then(list => { source = list as Mentions; all = optionsOf(source); paint(); }, () => undefined);
    asked = open;
    chosen = 0;
    paint();
  };
  input.onblur = close;
  input.onclick = () => { if (!root.hidden) paint(); };
  return { root, key(event) {
    if (root.hidden || event.isComposing) return false;
    const move = { ArrowDown: 1, ArrowUp: -1 }[event.key];
    if (move) { chosen = (chosen + move + shown.length) % shown.length; paint(); }
    else if ((event.key === "Enter" && !event.shiftKey) || event.key === "Tab") choose(shown[chosen]);
    else if (event.key === "Escape") close();
    else return false;
    event.preventDefault();
    return true;
  } };
}
