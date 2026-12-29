import { localize } from "../../../backend-ts/src/core/web/i18n.ts";
import { ui } from "./ui.ts";
import { icon, tag, type State } from "../../../backend-ts/src/core/web/dom.ts";
import type { Mentions } from "../../../backend-ts/src/core/web/mention.ts";
import type { uploads } from "../../../backend-ts/src/core/web/uploads.ts";
import { mentionRows, shortcutAt, suggestions, type MentionTab, type Sources, type Suggestion } from "./chatSuggestions.ts";
import type { chatModel } from "./chatModel.ts";
import type { Go } from "./views.ts";

export function chatMenu(
  input: HTMLTextAreaElement,
  files: () => ReturnType<typeof uploads>,
  model: ReturnType<typeof chatModel>,
  go: Go,
  search: () => void,
) {
  const list = tag("div", "chat-options", { id: "chat-menu", role: "listbox" });
  const tabs = tag("div", "ds-tabs", { role: "tablist", "aria-label": "引用类型" });
  const attach = tag("button", "action", { type: "button" }, icon("paperclip", 14), "引用文件");
  const header = tag("div", "chat-mention-head", {}, tabs, attach);
  const root = tag("div", "lab-mention chat-menu", {}, header, list);
  let preferred: MentionTab | undefined;
  for (const tab of ["agent", "project"] as const) {
    const button = tag("button", "", {
      type: "button", role: "tab", "data-tab": tab, "aria-controls": list.id,
    }, tab === "agent" ? "Agent" : "项目");
    button.onclick = () => switchTab(tab);
    tabs.append(button);
  }
  localize(() => {
    tabs.ariaLabel = ui("引用类型", "Mention type");
    tabs.lastElementChild!.textContent = ui("项目", "Projects");
    attach.lastChild!.textContent = ui("引用文件", "Attach file");
  });
  // 切分类和选文件都保留输入框焦点，避免 blur 先关掉菜单。
  header.onmousedown = (event) => event.preventDefault();
  attach.onclick = () => choose({ title: "引用文件", hint: "", action: "attach" });

  function switchTab(tab: MentionTab) {
    preferred = tab;
    paint();
  }
  const sources: Sources = {
    mentions: {}, skills: [], files: [], mcp: false,
    get models() { return model.options; },
  };
  let pending: AbortController | undefined, failed = false;
  let rows: Suggestion[] = [], active = 0, start = -1;
  input.setAttribute("aria-controls", list.id);
  input.setAttribute("aria-autocomplete", "list");

  function close() {
    pending?.abort();
    pending = undefined;
    start = -1;
    preferred = undefined;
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
    const row = list.querySelector("#chat-option-" + index);
    if (!row) return;
    list.querySelector('[aria-selected="true"]')?.setAttribute("aria-selected", "false");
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
    if (row.action === "attach") files().picker.click();
    else if (row.file) files().reuse(row.file);
    else if (row.route) go(row.route);
    else if (row.action === "search") search();
    else if (row.model) void model.choose(row.model);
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
    rows = suggestions(token, sources);
    header.hidden = symbol !== "@";
    if (symbol === "@") {
      const result = mentionRows(rows, preferred);
      rows = result.rows;
      for (const button of tabs.querySelectorAll("button")) {
        const current = button.dataset.tab === result.tab;
        button.setAttribute("aria-selected", String(current));
        if (current) button.setAttribute("aria-current", "page");
        else button.removeAttribute("aria-current");
      }
      if (pending) hint = ui("正在读取 Agent 和项目…", "Loading agents and projects…");
      else if (failed) hint = ui("没能读取 Agent 和项目，点 @ 重试", "Could not load agents and projects. Click @ to retry.");
      else if (!rows.length && !word) hint = result.tab === "agent" ? ui("暂无可用的 Agent", "No agents available") : ui("暂无项目", "No projects");
    }
    if (!rows.length && symbol === "/" && word.startsWith("model ")) hint = ui("没有其他匹配的模型", "No other matching models");
    if (!rows.length && !hint) {
      hint = symbol === "$" && !word ? ui("暂无启用的技能", "No enabled skills") : ui("没有匹配项", "No matches");
    }
    list.ariaLabel = symbol === "@" ? ui("引用", "Mention") : symbol === "$" ? ui("技能", "Skills") : ui("快捷命令", "Commands");
    list.replaceChildren();
    list.scrollTop = 0;
    if (hint) list.append(tag("div", "lab-note", { role: "status" }, hint));
    for (const [i, item] of rows.entries()) {
      const row = tag("div", "lab-mention-row", { id: "chat-option-" + i, role: "option", title: item.hint },
        tag("strong", "cut", {}, item.title), tag("span", "lab-note cut", {}, item.hint));
      row.onmousedown = (e) => e.preventDefault();
      row.onmousemove = () => { if (active !== i) select(i, false); };
      row.onclick = () => choose(item);
      list.append(row);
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
    root, close,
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
      // 刚打 @ 时可用左右键切分类，输入关键词后照常移动光标。
      else if (!header.hidden && (e.key === "ArrowLeft" || e.key === "ArrowRight") &&
        !e.shiftKey && !e.metaKey && !e.ctrlKey && !e.altKey &&
        input.selectionStart === input.value.length && input.value.endsWith("@")) {
        switchTab(e.key === "ArrowLeft" ? "agent" : "project");
      } else if (e.key === "ArrowUp" || e.key === "ArrowDown") {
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
