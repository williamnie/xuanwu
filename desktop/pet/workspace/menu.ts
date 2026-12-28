// 系统菜单只在 macOS 工作台中使用。键盘、辅助功能和多选列表保留 WebKit 原行为。
function single(target: EventTarget | null): target is HTMLSelectElement {
  return (
    target instanceof HTMLSelectElement &&
    !target.multiple &&
    target.size <= 1 &&
    !target.matches(":disabled") &&
    target.options.length > 0 &&
    target.options.length <= 256 &&
    !target.querySelector("optgroup")
  );
}

let showing = false;
async function popup(select: HTMLSelectElement) {
  const initial = select.selectedIndex;
  const values = Array.from(select.options, (o) => o.value);
  const options = Array.from(select.options, (o) => ({ label: o.label, disabled: o.disabled || o.hidden }));
  const rect = select.getBoundingClientRect();
  showing = true;
  select.focus({ preventScroll: true });
  select.setAttribute("data-menu", "");
  try {
    const response = await fetch("/desktop/choice", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        x: Math.max(0, Math.round(rect.left)),
        y: Math.max(0, Math.round(rect.bottom + 3)),
        options,
        selected: initial,
      }),
    });
    if (!response.ok) throw new Error();
    const index: number = await response.json();
    if (
      !select.isConnected ||
      !single(select) ||
      select.selectedIndex !== initial ||
      !Number.isInteger(index) ||
      index < 0 ||
      index === initial
    )
      return;
    // 快照在菜单打开后可能换掉项目、设备或模型，不能选到重排后的另一项。
    const o = select.options[index];
    if (!o || o.disabled || o.hidden || o.value !== values[index] || o.label !== options[index]?.label) return;
    select.selectedIndex = index;
    select.dispatchEvent(new Event("input", { bubbles: true }));
    select.dispatchEvent(new Event("change", { bubbles: true }));
  } catch {
    select.dataset.useSystemPicker = "true";
  } finally {
    select.removeAttribute("data-menu");
    showing = false;
  }
}
if (location.protocol === "mygo:" && navigator.platform.startsWith("Mac")) {
  document.addEventListener(
    "mousedown",
    (event) => {
      const element = event.target;
      if (event.button !== 0 || event.ctrlKey || !single(element) || element.dataset.useSystemPicker) return;
      if (Array.from(element.options).some((o) => o.label.length > 240)) return;
      event.preventDefault();
      if (!showing) void popup(element);
    },
    true,
  );
}
