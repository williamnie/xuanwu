import { icon, tag } from "../../../backend-ts/src/core/web/dom.ts";
import { menuBounds, nextChoice, searchChoice, stillCurrent } from "./choices.ts";

// 共享表单继续持有值和校验规则，工作台只在交互层提供一个可聚焦的下拉按钮。
const inputs = new WeakMap<HTMLSelectElement, HTMLButtonElement>();
let opened: { source: HTMLSelectElement; close: () => void; layout: () => void } | undefined;
let serial = 0;

function optionState(option: HTMLOptionElement) {
  const group = option.parentElement;
  const parent = group instanceof HTMLOptGroupElement ? group : null;
  return {
    option, index: option.index, text: option.label, label: option.label, value: option.value,
    disabled: option.disabled || !!parent?.disabled,
    hidden: option.hidden || !!parent?.hidden,
  };
}

function open(source: HTMLSelectElement, button: HTMLButtonElement, firstKey?: string) {
  opened?.close();
  if (source.matches(":disabled") || !button.isConnected || button.hidden) return;
  const all = Array.from(source.options, optionState).filter(row => !row.hidden);
  if (!all.length) return;
  const initial = source.selectedIndex;
  const selected = all.findIndex(row => row.index === initial);
  const id = "desk-options-" + ++serial;
  const menu = tag("div", "lab-mention desk-options", { role: "listbox", id });
  const label = button.getAttribute("aria-label");
  if (label) menu.ariaLabel = label;
  else menu.setAttribute("aria-labelledby", button.id);
  const rows = all.map(({ text, disabled }, i) => {
    const row = tag("div", "lab-mention-row", {
      id: id + "-" + i, role: "option", "aria-selected": String(i === selected), "aria-disabled": String(disabled),
    }, tag("span", "", {}, text), i === selected && icon("check", 14));
    row.onmousedown = event => event.preventDefault();
    row.onclick = () => choose(i);
    return row;
  });
  let active = -1, typed = "", lastKey = 0;
  let frame = 0;
  const events = new AbortController();
  const signal = events.signal;
  function close() {
    if (signal.aborted) return;
    events.abort();
    cancelAnimationFrame(frame);
    opened = undefined;
    menu.remove();
    button.setAttribute("aria-expanded", "false");
    button.removeAttribute("aria-activedescendant");
    button.removeAttribute("aria-controls");
  }
  function choose(i: number) {
    if (signal.aborted || i < 0 || all[i].disabled) return;
    const was = all[i], now = source.options[was.index];
    close();
    if (!source.isConnected || source.matches(":disabled") || source.selectedIndex !== initial || selected === i ||
        !now || now !== was.option || optionState(now).hidden || !stillCurrent(was, optionState(now))) return;
    source.selectedIndex = now.index;
    source.dispatchEvent(new Event("input", { bubbles: true }));
    source.dispatchEvent(new Event("change", { bubbles: true }));
    // 选择语言、项目等可能立即重画整个表单。重新聚焦等价的入口。
    if (!button.isConnected && label) {
      queueMicrotask(() => {
        const matches = Array.from(document.querySelectorAll<HTMLButtonElement>(".desk-choice"))
          .filter(b => (source.classList.contains("lab-language") ? b.classList.contains("lab-language") : b.ariaLabel === label) && b.getClientRects().length);
        if (matches.length === 1 && document.activeElement === document.body) matches[0].focus({ preventScroll: true });
      });
    }
  }
  function highlight(i: number) {
    if (i < 0) return;
    rows[active]?.removeAttribute("data-active");
    active = i;
    const row = rows[i];
    row.setAttribute("data-active", "");
    button.setAttribute("aria-activedescendant", row.id);
    // 只滚选项区，不带动设置页或对话框。
    const top = row.offsetTop, end = top + row.offsetHeight;
    if (top < menu.scrollTop) menu.scrollTop = top;
    else if (end > menu.scrollTop + menu.clientHeight) menu.scrollTop = end - menu.clientHeight;
  }
  function type(key: string) {
    const now = performance.now();
    typed = (now - lastKey < 650 ? typed : "") + key;
    lastKey = now;
    let i = searchChoice(all, active, typed);
    if (i < 0 && typed.length > 1) i = searchChoice(all, active, typed = key);
    highlight(i);
  }
  function keydown(e: KeyboardEvent) {
    if (e.isComposing) return;
    if (e.key === "Tab") return close();
    if (e.key === "Escape") close();
    else if (e.key === "Enter" || e.key === " ") choose(active);
    else if (e.key === "Home" || e.key === "End") highlight(nextChoice(all, -1, e.key === "Home" ? 1 : -1));
    else if (e.key === "ArrowDown" || e.key === "ArrowUp") highlight(nextChoice(all, active, e.key === "ArrowDown" ? 1 : -1));
    else if (e.key.length === 1 && !e.ctrlKey && !e.metaKey && !e.altKey) type(e.key);
    else return;
    e.preventDefault();
    e.stopPropagation();
  }
  button.focus({ preventScroll: true });
  const anchor = button.getBoundingClientRect();
  function layout() {
    if (frame) return;
    frame = requestAnimationFrame(() => {
      frame = 0;
      const rect = button.getBoundingClientRect();
      if (rect.x !== anchor.x || rect.y !== anchor.y || rect.width !== anchor.width || rect.height !== anchor.height) close();
    });
  }
  opened = { source, close, layout };
  button.setAttribute("aria-expanded", "true");
  button.setAttribute("aria-controls", id);
  menu.append(...rows);
  // 弹窗内的菜单也要属于该 dialog；支持 popover 时进入顶层，避免被祖先的 overflow 裁切。
  const dialog = button.closest("dialog");
  (dialog ?? document.body).append(menu);
  if (menu.showPopover) {
    menu.setAttribute("popover", "manual");
    menu.showPopover();
  }
  const bounds = menuBounds(anchor, innerWidth, innerHeight, menu.offsetWidth);
  menu.style.width = bounds.width + "px";
  menu.style.left = bounds.left + "px";
  menu.style.maxHeight = bounds.height + "px";
  menu.style[bounds.up ? "bottom" : "top"] = bounds.edge + "px";
  const last = firstKey === "End" || firstKey === "ArrowUp";
  const edge = last || firstKey === "Home";
  highlight(!edge && selected >= 0 && !all[selected].disabled ? selected : nextChoice(all, -1, last ? -1 : 1));
  if (firstKey?.length === 1 && firstKey !== " ") type(firstKey);
  button.addEventListener("keydown", keydown, { signal });
  button.addEventListener("blur", close, { signal });
  document.addEventListener("pointerdown", e => {
    if (!menu.contains(e.target as Node) && !button.contains(e.target as Node)) close();
  }, { capture: true, signal });
  document.addEventListener("scroll", e => {
    if (e.target === document || (e.target instanceof Element && e.target.contains(button))) close();
  }, { capture: true, signal });
  window.addEventListener("resize", close, { signal });
  window.addEventListener("blur", close, { signal });
  dialog?.addEventListener("close", close, { signal });
}

function attach(source: HTMLSelectElement) {
  const button = tag("button", "desk-choice", {
    id: "desk-choice-" + ++serial, type: "button", role: "combobox", "aria-expanded": "false", "aria-haspopup": "listbox",
  }, tag("span", "cut"), icon("chevron-down", 14));
  inputs.set(source, button);
  // macOS 上按下按钮会先触发 blur；把焦点交给 open，第二次点击才能正常收起。
  button.onmousedown = e => { if (e.button === 0) e.preventDefault(); };
  button.onclick = () => opened?.source === source ? opened.close() : open(source, button);
  button.onkeydown = event => {
    if (opened?.source === source || event.isComposing || event.metaKey || event.ctrlKey) return;
    if (!["ArrowUp", "ArrowDown", "Home", "End"].includes(event.key) && (event.key.length !== 1 || event.key === " " || event.altKey)) return;
    event.preventDefault();
    event.stopPropagation();
    open(source, button, event.key);
  };
  // 代码设置 value 不会发出 input/change，例如保存失败回退、切换助手还原默认值。
  for (const key of ["value", "selectedIndex"] as const) {
    const prop = Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, key)!;
    Object.defineProperty(source, key, {
      configurable: true, get: prop.get,
      set(value) {
        const before = source.selectedIndex;
        prop.set!.call(source, value);
        if (before !== source.selectedIndex) sync(source);
      },
    });
  }
  source.addEventListener("change", () => sync(source));
  source.addEventListener("invalid", e => {
    e.preventDefault();
    button.ariaInvalid = "true";
    button.focus();
  });
  return button;
}

function sync(source: HTMLSelectElement) {
  const known = inputs.get(source);
  if (!source.isConnected || source.multiple || source.size > 1) {
    known?.remove();
    source.removeAttribute("data-choice-source");
    if (opened?.source === source) opened.close();
    return;
  }
  const focused = document.activeElement === source;
  const button = known ?? attach(source);
  const holder = source.parentElement!;
  if (!source.hasAttribute("data-choice-source")) source.setAttribute("data-choice-source", "");
  if (holder.classList.contains("ds-chip-select")) {
    holder.classList.replace("ds-chip-select", "desk-choice-host");
    holder.replaceChildren(button, source);
  } else if (source.previousElementSibling !== button) source.before(button);
  const chip = holder.classList.contains("desk-choice-host");
  const text = source.selectedOptions[0]?.label ?? "";
  const label = source.getAttribute("aria-label") || source.closest("label")?.querySelector("span")?.textContent || source.name;
  button.className = "desk-choice " + (chip ? "ds-chip-select" : source.className || "ds-input");
  button.ariaLabel = label || null;
  const labelledBy = source.getAttribute("aria-labelledby");
  if (labelledBy) button.setAttribute("aria-labelledby", labelledBy);
  else button.removeAttribute("aria-labelledby");
  button.title = source.title || text;
  button.hidden = source.hidden;
  button.disabled = source.matches(":disabled") || !source.options.length;
  button.ariaRequired = String(source.required);
  if (source.validity.valid) button.removeAttribute("aria-invalid");
  if (focused) button.focus({ preventScroll: true });
  if (button.firstChild!.textContent !== text) button.firstChild!.textContent = text;
  if (opened?.source === source) opened.close();
}

function collect(node: Node, pending: Set<HTMLSelectElement>) {
  if (!(node instanceof Element)) return;
  if (node instanceof HTMLSelectElement) pending.add(node);
  else if (node.childElementCount) node.querySelectorAll("select").forEach(select => pending.add(select));
}

// 只处理变动的字段。看板、任务弹窗、设置页都可能在初始化之后才挂载。
const observer = new MutationObserver(records => {
  const pending = new Set<HTMLSelectElement>();
  for (const record of records) {
    const target = record.target instanceof Element ? record.target : record.target.parentElement;
    const source = target?.closest("select");
    if (source) pending.add(source);
    else if (record.type === "childList") {
      for (const node of record.addedNodes) collect(node, pending);
      for (const node of record.removedNodes) collect(node, pending);
    } else if (target instanceof HTMLFieldSetElement) collect(target, pending);
  }
  pending.forEach(sync);
  opened?.layout();
});
observer.observe(document.body, {
  subtree: true, childList: true, characterData: true, attributes: true,
  attributeFilter: ["hidden", "disabled", "selected", "value", "label", "aria-label", "aria-labelledby", "required", "size", "multiple", "style", "class"],
});
document.querySelectorAll("select").forEach(sync);
document.addEventListener("reset", e => {
  if (e.target instanceof HTMLFormElement) {
    const form = e.target;
    queueMicrotask(() => form.querySelectorAll("select").forEach(sync));
  }
});
