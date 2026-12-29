import { currentLanguage, localize } from "../../../backend-ts/src/core/web/i18n.ts";

export const ui = (zh: string, en: string) => currentLanguage() === "zh" ? zh : en;

// 只绑定常驻按钮。保留图标和事件，快照里的按钮由 paint 随语言更新。
export function bindButton(button: HTMLButtonElement, label: () => string) {
  const text = [...button.childNodes].find((node) => node.nodeType === Node.TEXT_NODE);
  localize(() => {
    const value = label();
    button.title = value;
    button.setAttribute("aria-label", value);
    if (text) text.textContent = value;
  });
}
