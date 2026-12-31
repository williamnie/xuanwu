/// <reference lib="dom" />
/// <reference lib="dom.iterable" />
import { t, zh } from "./i18n.ts";
import { needsAttention } from "./zh.ts";
import { clockText, icon, tag, note, prose } from "./dom.ts";
import { brandMark } from "./identity.ts";
import type { Line } from "./history.ts";
import { fileLink } from "./uploads.ts";
import { toolCallsView } from "./toolCallsView.ts";

// 看板的任务汇报按玄武回复逐条显示，来源仍保留在原消息上。
const boardReport = (line: Line) => line.how === "proactive" && line.from === zh.board;

/** 卡和倒计时另摆在输入框上方。没有关联动作的求助、报错也尽量留全文。 */
export function canFold(line: Line): boolean {
  return (line.how === "reply" || line.how === "proactive") && !line.attention
    && !line.tools?.some(call => call.status === "failed" || call.status === "pending")
    && !needsAttention.test([line.text, ...line.did].join("\n"));
}

export function batches(lines: Line[]): Line[][] {
  const result: Line[][] = [];
  let away: Line[] | undefined;
  for (const line of lines) {
    if (line.how === "proactive" && !boardReport(line) && canFold(line)) {
      if (!away) result.push(away = []);
      away.push(line);
    } else {
      away = undefined;
      result.push([line]);
    }
  }
  return result;
}

/** 展开选择跟着句子编号，来新消息不重置。 */
export function transcript() {
  const full = new Set<number>(), actions = new Set<number>();
  const calls = toolCallsView();
  function did(line: Line) {
    if (line.tools?.length) return calls(line.id, line.tools);
    if (!line.did.length) return null;
    const details = tag("details", "lab-did", {},
      tag("summary", "", {}, icon("chevron-right", 13), tag("span", "", {}, t("actionsTaken", line.did.length))),
      tag("ul", "", {}, ...line.did.map(text => tag("li", "", {}, text))));
    details.open = actions.has(line.id);
    details.ontoggle = () => { if (details.open) actions.add(line.id); else actions.delete(line.id); };
    return details;
  }
  function one(line: Line, current: boolean, grouped: boolean) {
    const attrs = { "data-line": String(line.id) };
    const time = tag("time", "ds-mono-label", {}, clockText(line.at));
    if (line.how === "owner") return tag("article", "lab-mine", attrs,
      tag("div", "ds-bubble ds-bubble--user", {},
        tag("div", "ds-msg-head", {}, time, line.from === zh.web ? null : tag("span", "ds-mono-label lab-from", {}, line.from)),
        line.files.length ? tag("div", "lab-picks", {}, ...line.files.map(fileLink)) : null, line.text ? prose(line.text) : null));
    const text = prose(line.text);
    if (line.how === "system") return tag("article", current ? "lab-system ds-bubble ds-bubble--error" : "lab-system", attrs, time, text);
    const head = tag("div", "ds-msg-head", {}, line.how === "reply" || boardReport(line) ? brandMark() : null, tag("span", "ds-role", {}, line.how === "reminder" ? t("reminder") : t("brand")),
      time);
    const log = line.how === "reminder" ? null : did(line);
    const article = tag("article", "lab-line", { ...attrs, "data-how": line.how }, head, text, log);
    // 表格不能按行截一半。成组的提醒仍可逐条展开，预览只读排版后的文字。
    if (!canFold(line) || (!grouped && text.querySelector("table"))) return article;
    const preview = grouped ? [...text.children].map(el => el.textContent).join(" ").replace(/\s+/g, " ").trim() : "";
    const toggle = tag("button", grouped ? "lab-preview" : "ds-btn ds-btn--sm", { type: "button" });
    if (grouped) article.prepend(toggle);
    else text.after(toggle);
    function show(open: boolean) {
      toggle.setAttribute("aria-expanded", String(open));
      if (grouped) {
        head.hidden = text.hidden = !open;
        if (log) log.hidden = !open;
        toggle.textContent = open ? t("collapse") : clockText(line.at) + " · " + (preview || text.textContent);
      } else {
        text.classList.toggle("lab-clamped", !open);
        toggle.textContent = open ? t("collapse") : t("expand");
      }
    }
    toggle.onclick = () => {
      if (full.has(line.id)) full.delete(line.id); else full.add(line.id);
      show(full.has(line.id));
      if (!grouped && !full.has(line.id)) toggle.scrollIntoView({ block: "nearest" });
    };
    show(grouped && full.has(line.id));
    return article;
  }
  function draw(lines: Line[], error?: Line) {
    return batches(lines).map(group => group.length === 1 ? one(group[0], group[0] === error, false)
      : tag("section", "lab-away", {}, note(t("updates", group.length)), ...group.map(line => one(line, false, true))));
  }
  // 算浏览器实际排出来的行，窄屏换行也算。
  function measure(root: HTMLElement) {
    const clipped = (el: Element) => el.scrollHeight > el.clientHeight + 1;
    const checks = [...root.querySelectorAll<HTMLElement>(".lab-clamped")].map(text => ({
      text, toggle: text.nextElementSibling as HTMLButtonElement,
      short: !clipped(text) && ![...text.querySelectorAll("pre")].some(clipped),
    }));
    for (const { text, toggle, short } of checks) {
      toggle.hidden = short;
      if (!short && full.has(Number(text.parentElement!.dataset.line))) {
        text.classList.remove("lab-clamped");
        toggle.setAttribute("aria-expanded", "true");
        toggle.textContent = t("collapse");
      }
    }
  }
  return { draw, measure, reveal(id: number) { full.add(id); } };
}
