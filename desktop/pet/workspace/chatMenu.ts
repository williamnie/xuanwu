import { tag, type State } from "../../../backend-ts/src/core/web/dom.ts";
import type { Mentions } from "../../../backend-ts/src/core/web/mention.ts";
import type { uploads } from "../../../backend-ts/src/core/web/uploads.ts";
import { shortcutAt, suggestions, type Sources, type Suggestion } from "./chatSuggestions.ts";
import type { Go } from "./views.ts";

export function chatMenu(
  input: HTMLTextAreaElement,
  files: ReturnType<typeof uploads>,
  model: HTMLSelectElement,
  go: Go,
  search: () => void,
) {
  const root = tag("div", "lab-mention chat-menu", { id: "chat-menu", role: "listbox" });
  const sources: Sources = { mentions: {}, skills: [], files: [], mcp: false };
  let pending: AbortController | undefined, failed = false;
  let rows: Suggestion[] = [], active = 0, start = -1;
  input.setAttribute("aria-controls", root.id);
  input.setAttribute("aria-autocomplete", "list");

  function close() {
    pending?.abort();
    pending = undefined;
    start = -1;
    root.hidden = true;
    input.setAttribute("aria-expanded", "false");
    input.removeAttribute("aria-activedescendant");
  }
  close();

  async function load(controller: AbortController) {
    try {
      const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(8000)]);
      const response = await fetch("/api/agents", { signal });
      if (!response.ok) throw Error();
      const data: Mentions = await response.json();
      if (!Array.isArray(data.agents)) throw Error();
      if (!controller.signal.aborted) sources.mentions = data;
    } catch {
      if (!controller.signal.aborted) failed = true;
    } finally {
      if (!controller.signal.aborted) {
        pending = undefined;
        paint();
      }
    }
  }

  function select(index: number, scroll = true) {
    active = index;
    const row = root.querySelector("#chat-option-" + index);
    if (!row) return;
    root.querySelector('[aria-selected="true"]')?.setAttribute("aria-selected", "false");
    row.setAttribute("aria-selected", "true");
    input.setAttribute("aria-activedescendant", row.id);
    if (scroll) row.scrollIntoView({ block: "nearest" });
  }
  function replace(from: number, text: string, end = input.selectionEnd) {
    input.setRangeText(text, from, end, "end");
    input.focus();
    input.dispatchEvent(new Event("input"));
  }
  function choose(row: Suggestion) {
    const token = shortcutAt(input.value, input.selectionStart);
    if (!token) return close();
    if (row.action === "model") {
      replace(token.from, "/model ");
      return;
    }
    const insert = row.insert ?? "";
    const space = insert && insert !== "$";
    const end = input.selectionEnd;
    close();
    // 补全后光标越过分隔空格，避免在句子中间选完又弹出同一个菜单。
    replace(token.from, insert + (space ? " " : ""), space && input.value[end] === " " ? end + 1 : end);
    if (row.action === "attach") files.picker.click();
    else if (row.file) files.reuse(row.file);
    else if (row.route) go(row.route);
    else if (row.action === "search") search();
    else if (row.model && !model.disabled) {
      model.value = row.model;
      model.dispatchEvent(new Event("change", { bubbles: true }));
    }
  }
  function paint() {
    const token = shortcutAt(input.value, input.selectionStart);
    if (!token || input.selectionStart !== input.selectionEnd) return close();
    const { symbol, from, word } = token;
    if (symbol !== "@") close();
    else if (start !== from) {
      close();
      start = from;
      sources.mentions = {};
      failed = false;
      pending = new AbortController();
      void load(pending);
    }
    let hint = "";
    if (symbol === "@") {
      if (pending) hint = "正在读取 Agent 和项目…";
      else if (failed) hint = "没能读取 Agent 和项目，点 @ 重试";
      else if (!sources.mentions.agents?.length && !sources.mentions.projects?.length) hint = "暂无 Agent 或项目";
    }
    if (symbol === "/" && word.startsWith("model ")) {
      const query = word.slice(6).toLowerCase();
      rows = Array.from(model.options)
        .filter((o) => !o.disabled && !o.selected && o.label.toLowerCase().includes(query))
        .map((o) => ({ title: o.label, hint: "切换主脑", model: o.value }));
      if (!rows.length) hint = "没有其他匹配的模型";
    } else rows = suggestions(token, sources);
    if (!rows.length && !hint) {
      hint = symbol === "$" && !word ? "暂无启用的技能" : "没有匹配项";
    }
    root.ariaLabel = symbol === "@" ? "引用" : symbol === "$" ? "技能" : "快捷命令";
    root.replaceChildren();
    if (hint) root.append(tag("div", "lab-note", { role: "status" }, hint));
    for (const [i, item] of rows.entries()) {
      const row = tag("div", "lab-mention-row", { id: "chat-option-" + i, role: "option", title: item.hint },
        tag("strong", "cut", {}, item.title), tag("span", "lab-note cut", {}, item.hint));
      row.onmousedown = (e) => e.preventDefault();
      row.onmousemove = () => { if (active !== i) select(i, false); };
      row.onclick = () => choose(item);
      root.append(row);
    }
    root.hidden = false;
    input.setAttribute("aria-expanded", "true");
    input.removeAttribute("aria-activedescendant");
    select(0);
  }

  input.addEventListener("input", paint);
  input.addEventListener("blur", close);
  input.addEventListener("click", paint);
  input.addEventListener("keyup", (e) => {
    if (!root.hidden && ["ArrowLeft", "ArrowRight", "Home", "End"].includes(e.key)) paint();
  });
  return {
    root,
    show(s: State) {
      sources.skills = s.skills;
      sources.mcp = !!s.mcp;
      const recent = s.talk.slice().reverse().flatMap((line) => line.how === "owner" ? line.files : []);
      sources.files = [...new Map(recent.map((file) => [file.id, file])).values()];
    },
    open(symbol: "@" | "$" | "/") {
      const token = shortcutAt(input.value, input.selectionStart);
      close();
      if (token?.symbol === symbol && input.selectionStart === input.selectionEnd) {
        input.focus();
        paint();
        return;
      }
      const from = token?.word === "" ? token.from : input.selectionStart;
      replace(from, (from && !/\s/.test(input.value[from - 1]) ? " " : "") + symbol);
    },
    key(e: KeyboardEvent) {
      if (root.hidden) return false;
      if (e.key === "Escape") close();
      else if (e.key === "ArrowUp" || e.key === "ArrowDown") {
        if (rows.length) select((active + (e.key === "ArrowUp" ? -1 : 1) + rows.length) % rows.length);
      } else if (e.key === "Tab" || e.key === "Enter") {
        if (e.key === "Tab" && !rows.length) return false;
        if (rows[active] && !(pending && rows[active].action === "attach")) choose(rows[active]);
        else if (!pending) close();
      } else return false;
      e.preventDefault();
      e.stopPropagation();
      return true;
    },
  };
}
