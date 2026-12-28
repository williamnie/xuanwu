/// <reference lib="dom" />
/// <reference lib="dom.iterable" />

type Field = HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement;
interface Draft { hash: string; project?: string; edit?: string; values: Record<string, string> }
const key = "lab-draft";
const fieldName = (box: Field) => box.dataset.draft ?? box.dataset.edit!;
// 对话的草稿收起来也算，别的看不见的框不算。
const fields = () => [...document.querySelectorAll<Field>("#app [data-edit], #app [data-draft]")]
  .filter(box => (box.dataset.draft === "chat" || !box.closest("[hidden]")) && !box.disabled && box.type !== "password");

/** 只接回这个标签页刷新前的普通输入。密钥、登录网址、配对码不登记。 */
export function onReload(project?: () => string): Draft | undefined {
  window.addEventListener("pagehide", () => {
    const boxes = fields();
    const edit = boxes.find(box => box.dataset.edit)?.dataset.edit;
    const values = Object.fromEntries(boxes.filter(box => box.value !== box.dataset.saved).map(box => [fieldName(box), box.value]));
    try { sessionStorage.setItem(key, JSON.stringify({ hash: location.hash, edit, values, project: project?.() })); }
    catch { /* 浏览器禁用了存储或草稿过大 */ }
  });
  try {
    const saved = sessionStorage.getItem(key);
    sessionStorage.removeItem(key);
    if (!saved || (performance.getEntriesByType("navigation")[0] as PerformanceNavigationTiming)?.type !== "reload") return;
    const draft: Draft = JSON.parse(saved);
    if (draft?.hash === location.hash && draft.values) return draft;
  } catch { /* 没有可恢复的草稿 */ }
}

export function restore(draft: Draft) {
  // 先恢复下拉框，搜索服务等选择会决定接下来出现哪些输入框。
  for (const box of fields()) {
    if (!(box instanceof HTMLSelectElement)) continue;
    const value = draft.values[fieldName(box)];
    if (typeof value !== "string" || box.value === value) continue;
    if (![...box.options].some(option => option.value === value && !option.disabled)) continue;
    box.value = value;
    box.dispatchEvent(new Event("change"));
  }
  for (const box of fields()) {
    const value = draft.values[fieldName(box)];
    if (!(box instanceof HTMLSelectElement) && typeof value === "string") box.value = value;
  }
}
