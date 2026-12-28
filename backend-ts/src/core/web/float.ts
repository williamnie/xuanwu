/// <reference lib="dom" />
import { localize, t } from "./i18n.ts";
import type { dockMode } from "./workspace.ts";
import { icon, tag } from "./dom.ts";

interface Parts { composer: HTMLFormElement; input: HTMLTextAreaElement; /** 有没有还没发的话或附件。 */ drafted(): boolean; /** 要点的、倒计时的卡。 */ desk: HTMLElement; problem: HTMLElement; chat(): void }

/** 输入框只有一个：首页、对话和任务单页贴底，别的页收成右下角一小条，点开再写。搬来搬去，写到一半的字都在。 */
export function composerDock({ composer, input, drafted, desk, problem, chat }: Parts) {
  const bottom = tag("div", "lab-bottom"), root = tag("aside", "lab-float");
  const name = tag("strong"), sub = tag("small"), title = tag("strong");
  const mark = () => tag("span", "lab-float-mark", {}, icon("message-circle-more", 15));
  const launcher = tag("button", "lab-launcher", { type: "button", "aria-expanded": "false" }, mark(), tag("span", "lab-launcher-text", {}, name, sub), icon("chevron-up", 15));
  const whole = tag("button", "lab-float-brand", { type: "button" }, mark(), title, icon("arrow-right", 13));
  const fold = tag("button", "ds-icon-btn", { type: "button" }, icon("minimize-2", 15));
  /** 它最后说的那句。 */
  const last = tag("button", "lab-last", { type: "button" });
  const card = tag("section", "lab-float-card", {}, tag("header", "", {}, whole, fold), last);
  let open = false, place = "", words = "", thinking = false;
  root.append(launcher, card);
  localize(() => {
    root.ariaLabel = name.textContent = title.textContent = t("chat");
    launcher.title = t("openComposer");
    fold.title = fold.ariaLabel = t("foldComposer");
    whole.title = last.title = t("wholeChat");
    paint();
  });
  function paint(): void {
    launcher.hidden = open;
    launcher.setAttribute("aria-expanded", String(open));
    card.hidden = !open;
    last.hidden = !words;
    last.textContent = words;
    sub.textContent = thinking ? t("thinkingNow") : drafted() ? t("draftKept") : words;
    sub.hidden = !sub.textContent;
  }
  function expand(on: boolean): void {
    if (place !== "float") return void input.focus();
    open = on;
    paint();
    (on ? input : launcher).focus();
  }
  launcher.onclick = () => expand(true);
  fold.onclick = () => expand(false);
  whole.onclick = last.onclick = chat;
  card.onkeydown = event => { if (event.key === "Escape" && !event.defaultPrevented && !event.isComposing) expand(false); };
  return {
    bottom, root, expand,
    /** 换页时才搬。首页的卡摆在“要你拍板”里，由 slot 接着。 */
    move(page: ReturnType<typeof dockMode>, slot: HTMLElement): void {
      if (page === place) return;
      place = page;
      bottom.hidden = page === "float";
      root.hidden = !bottom.hidden;
      open = false;
      if (page === "float") {
        card.append(composer);
        root.prepend(desk, problem);
      } else {
        if (page === "home") slot.append(desk); else bottom.append(desk);
        bottom.append(problem, composer);
      }
      paint();
    },
    say(text: string, busy: boolean): void { words = text; thinking = busy; paint(); },
    /** 首次设置时只留出错的那一行。 */
    hide(): void { root.hidden = true; bottom.hidden = false; bottom.replaceChildren(problem); place = ""; },
  };
}
