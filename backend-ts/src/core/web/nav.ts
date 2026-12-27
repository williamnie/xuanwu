/// <reference lib="dom" />
import { numberText, t } from "./i18n.ts";
import { icon, type Kid, paint, tag } from "./dom.ts";

export interface Place { id: string; text: string; icon: string; /** 等着主人的件数。 */ count?: number }

/** 左边的导航：上面是玄武现在怎样，中间是去哪，下面是设置和深浅色。窄屏时横在顶上。 */
export function sidebar(tools: { go(id: string): void; brand: HTMLElement; status: HTMLElement; stopAll: HTMLElement; theme: HTMLElement; trial: Kid[] }) {
  const views = tag("nav", "lab-views"), set = tag("div", "lab-nav-set");
  const root = tag("header", "lab-nav", {},
    tag("div", "lab-nav-head", {}, tools.brand, tag("div", "lab-nav-now", {}, tools.status, tools.stopAll), ...tools.trial),
    views, tag("div", "lab-nav-foot", {}, set, tools.theme));
  const item = (one: Place, active: boolean, extra: Kid, code?: string) => {
    const node = tag("button", `ds-nav-item lab-nav-item${active ? " active" : ""}`, { type: "button", title: one.text, ...(active ? { "aria-current": "page" } : {}) },
      code && tag("span", "lab-nav-code", { "aria-hidden": "true" }, code), icon(one.icon, 15), tag("span", "t", {}, one.text), extra);
    node.onclick = () => tools.go(one.id);
    return node;
  };
  return {
    root,
    show(active: string, places: Place[], settings: Place & { attention: boolean }): void {
      paint(views, [active, places], () => places.map((one, index) => item(one, active === one.id,
        one.count ? tag("span", "lab-badge", { title: t("waitingForYou", one.count) }, numberText(one.count)) : null, `0${index + 1}`)));
      paint(set, [active === settings.id, settings], () => [item(settings, active === settings.id, settings.attention && tag("span", "lab-dot", { role: "img", "aria-label": t("attention") }))]);
    },
    /** 首次设置时只留名字和状态。 */
    quiet(on: boolean): void { views.hidden = set.hidden = tools.stopAll.hidden = on; },
  };
}
