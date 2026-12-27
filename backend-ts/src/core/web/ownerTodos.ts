/// <reference lib="dom" />
import type { AppOwnerTodos, AppTodoChange } from "../../app/appSubjectsContract.ts";
import { button, note, tag } from "./dom.ts";
import { pendingId, subject, subjectError } from "./reviewPanel.ts";
import { t } from "./i18n.ts";

const tabs = [["today", "今天要做"], ["upcoming", "往后几天"], ["undated", "没定日子"]] as const;
type View = typeof tabs[number][0];
type Row = AppOwnerTodos["todos"][number];
type Patch = AppTodoChange["patch"];
const field = (text: string, input: HTMLElement) => tag("label", "lab-field", {}, tag("span", "ds-mono-label", {}, text), input);
const localStamp = (at: number, zone: string) => new Intl.DateTimeFormat("sv-SE", { timeZone: zone, dateStyle: "short", timeStyle: "short" })
  .format(at).replace(" ", "T");

export function ownerTodosPanel(openWatch?: (id: number) => void) {
  const title = tag("h2", "ds-mono-label", {}, "今天要做"), status = note(""), list = tag("div");
  const input = tag("input", "ds-input", { placeholder: "记一件今天要做的事", maxlength: "200", "aria-label": "记一件今天要做的事" });
  status.setAttribute("role", "status");
  const choices = tag("div", "lab-actions");
  const root = tag("section", "lab-home-box", {}, tag("header", "", {}, title, choices), tag("div", "lab-review-body", {},
    tag("div", "lab-actions", {}, input, button("记下", create, { small: true })), status, list));
  let view: View = "today", version = "", ticket = 0, data: AppOwnerTodos | undefined;
  let busy = false, openId: number | undefined;
  const tabButtons = tabs.map(([name, label]) => button(label, async () => { view = name; title.textContent = label; openId = undefined; await load(); }, { small: true }));
  choices.append(...tabButtons);

  async function change(key: string, basis: string, patch: Patch, requestId?: string) {
    if (busy) return false;
    busy = true;
    const payload = { op: "todo", subjectKey: key, version: basis, patch };
    try {
      await subject("/api/subject", { ...payload, requestId: requestId ?? await pendingId(key, payload) });
      status.textContent = "";
      openId = undefined;
      await load();
      return true;
    } catch (error) { status.textContent = subjectError(error); return false; }
    finally { busy = false; }
  }

  let createIntent: { text: string; id: string } | undefined;
  async function create() {
    const text = input.value.trim();
    if (!text || !data) return;
    if (createIntent?.text !== text) createIntent = { text, id: crypto.randomUUID() };
    if (await change("todo:new", "0", { op: "create", title: text, day: data.today }, createIntent.id)) {
      input.value = "";
      createIntent = undefined;
    }
  }
  input.onkeydown = (event) => { if (event.key === "Enter" && !event.isComposing) { event.preventDefault(); void create(); } };

  function edit(row: Row, zone: string) {
    const name = tag("input", "ds-input", { maxlength: "200", value: row.title });
    const day = tag("input", "ds-input", { type: "date", value: row.day ?? "" });
    const time = tag("input", "ds-input", { type: "datetime-local", value: row.remindAt ? localStamp(row.remindAt, zone) : "" });
    const original = time.value;
    const repeat = tag("select", "ds-input", {}, ...[["", "不重复"], ["daily", "每天"], ["weekly", "每周"], ["monthly", "每月"]].map(([key, label]) =>
      tag("option", "", { value: key, ...((row.repeat ?? "") === key ? { selected: "" } : {}) }, label)));
    const pane = tag("details", "", {}, tag("summary", "lab-home-name", {}, row.title), tag("div", "lab-review-fields", {},
      field("要做的事", name), field("哪天做", day), field(`几点响 · ${zone}`, time), field("重复", repeat),
      tag("div", "lab-actions", {},
        button("保存", async () => {
          let remindAt: number | null | undefined;
          if (time.value !== original) {
            if (!time.value) remindAt = null;
            else {
              const [when, point] = time.value.split("T");
              try { remindAt = (await subject<{ at: number }>(`/api/subjects?view=wallTime&day=${encodeURIComponent(when)}&time=${encodeURIComponent(point)}`)).at; }
              catch (error) { status.textContent = subjectError(error); return; }
            }
          }
          await change(row.subjectKey, row.version, { op: "edit", title: name.value, day: day.value || null,
            ...(remindAt !== undefined ? { remindAt } : {}), repeat: (repeat.value || null) as Row["repeat"] });
        }, { small: true }),
        button("交给玄武", () => change(row.subjectKey, row.version, { op: "delegate" }), { small: true }),
        button(row.linked ? "取消这一步" : "删掉", () => change(row.subjectKey, row.version, { op: "remove", ...(row.linked ? { scope: "step" } : {}) }), { small: true }),
      )));
    pane.open = row.id === openId;
    pane.ontoggle = () => { if (pane.open) openId = row.id; else if (openId === row.id) openId = undefined; };
    return tag("div", "lab-row", {},
      tag("div", "lab-row-main", {}, pane, note([row.day ?? "没定日子", row.remindAt ? localStamp(row.remindAt, zone).slice(11) + " 响" : "",
        row.nudge ? t("todoNudge") : ""].filter(Boolean).join(" · "))),
      row.watch && openWatch ? button(t("watchOpen"), async () => openWatch(row.id), { small: true }) : null,
      button("勾掉", () => change(row.subjectKey, row.version, { op: "complete" }), { small: true }));
  }

  async function load() {
    const mine = ++ticket;
    tabButtons.forEach((btn, i) => btn.setAttribute("aria-pressed", String(tabs[i][0] === view)));
    try {
      const result = await subject<AppOwnerTodos>(`/api/subjects?view=${view}`);
      if (mine !== ticket) return;
      const was = data && JSON.stringify([data.zone, data.todos]);
      data = result;
      if (was !== JSON.stringify([result.zone, result.todos])) list.replaceChildren(...(result.todos.length ? result.todos.map(row => edit(row, result.zone)) : [note("没有待办")]));
    } catch (error) { if (mine === ticket) status.textContent = subjectError(error); }
  }
  return { root, show(next: string | undefined) {
    if (!next || next === version) return;
    version = next;
    void load();
  } };
}
