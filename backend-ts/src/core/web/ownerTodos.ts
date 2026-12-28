/// <reference lib="dom" />
import type { AppOwnerTodos, AppTodoChange } from "../../app/appSubjectsContract.ts";
import { button, icon, note, tag } from "./dom.ts";
import { pendingId, subject, subjectError } from "./reviewPanel.ts";
import { localize, t } from "./i18n.ts";

const tabs = [["today", "ownerToday"], ["upcoming", "ownerUpcoming"], ["undated", "ownerUndated"]] as const;
type View = typeof tabs[number][0];
type Row = AppOwnerTodos["todos"][number];
type Patch = AppTodoChange["patch"];
const field = (text: string, input: HTMLElement) => tag("label", "lab-field", {}, tag("span", "ds-mono-label", {}, text), input);
const localStamp = (at: number, zone: string) => new Intl.DateTimeFormat("sv-SE", { timeZone: zone, dateStyle: "short", timeStyle: "short" })
  .format(at).replace(" ", "T");

export function ownerTodosPanel(openWatch?: (id: number) => void) {
  const title = tag("h2", "ds-mono-label"), status = note(""), list = tag("div");
  const input = tag("input", "ds-input", { placeholder: t("ownerNew"), maxlength: "200", "aria-label": t("ownerNew") });
  status.setAttribute("role", "status");
  const choices = tag("div", "lab-actions");
  const add = button(t("ownerAdd"), create, { small: true });
  const entry = tag("div", "lab-actions", { hidden: "" }, input, add);
  const toggle = tag("button", "ds-icon-btn", { type: "button", "aria-expanded": "false" }, icon("plus", 16));
  const setEntry = (show: boolean) => {
    entry.hidden = !show;
    toggle.setAttribute("aria-expanded", String(show));
    if (show) input.focus();
  };
  toggle.onclick = () => setEntry(!!entry.hidden);
  const root = tag("section", "lab-home-box lab-owner", {}, tag("header", "", {}, title, choices), tag("div", "lab-review-body", {}, entry, status, list));
  let view: View = "today", version = "", ticket = 0, data: AppOwnerTodos | undefined;
  let busy = false, openId: number | undefined;
  const tabButtons = tabs.map(([name, label]) => button(t(label), async () => { view = name; openId = undefined; await load(); }, { small: true }));
  choices.append(...tabButtons, toggle);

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
      if (input.value.trim() === text) { input.value = ""; setEntry(false); }
      createIntent = undefined;
    }
  }
  input.onkeydown = (event) => { if (event.key === "Enter" && !event.isComposing) { event.preventDefault(); void create(); } };

  function edit(row: Row, zone: string, today: string) {
    const name = tag("input", "ds-input", { maxlength: "200", value: row.title });
    const day = tag("input", "ds-input", { type: "date", value: row.day ?? "" });
    const time = tag("input", "ds-input", { type: "datetime-local", value: row.remindAt ? localStamp(row.remindAt, zone) : "" });
    const original = time.value;
    const repeat = tag("select", "ds-input", {}, ...[["", t("ownerNoRepeat")], ["daily", t("daily")], ["weekly", t("weekly")], ["monthly", t("monthly")]].map(([key, label]) =>
      tag("option", "", { value: key, ...((row.repeat ?? "") === key ? { selected: "" } : {}) }, label)));
    const pane = tag("details", "", {}, tag("summary", "lab-home-name", {}, row.title), tag("div", "lab-review-fields", {},
      field(t("ownerTitle"), name), field(t("ownerDay"), day), field(t("ownerReminderZone", zone), time), field(t("ownerRepeat"), repeat),
      tag("div", "lab-actions", {},
        button(t("save"), async () => {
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
        button(t("ownerDelegate"), () => change(row.subjectKey, row.version, { op: "delegate" }), { small: true }),
        button(row.linked ? t("ownerRemoveStep") : t("ownerRemove"), () => change(row.subjectKey, row.version, { op: "remove", ...(row.linked ? { scope: "step" } : {}) }), { small: true }),
      )));
    pane.open = row.id === openId;
    pane.ontoggle = () => { if (pane.open) openId = row.id; else if (openId === row.id) openId = undefined; };
    const complete = button("", () => change(row.subjectKey, row.version, { op: "complete" }), { icon: "square", title: t("ownerComplete") });
    complete.className = "ds-icon-btn lab-check";
    complete.ariaLabel = t("ownerComplete") + " " + row.title;
    return tag("div", "lab-row", {}, complete,
      tag("div", "lab-row-main", {}, pane, note([row.day === today ? "" : row.day ?? t("ownerUndated"), row.remindAt ? t("ownerReminderAt", localStamp(row.remindAt, zone).slice(11)) : "",
        row.nudge ? t("todoNudge") : ""].filter(Boolean).join(" · "))),
      row.watch && openWatch ? button(t("watchOpen"), async () => openWatch(row.id), { small: true }) : null);
  }

  async function load() {
    const mine = ++ticket;
    tabButtons.forEach((btn, i) => btn.setAttribute("aria-pressed", String(tabs[i][0] === view)));
    try {
      const result = await subject<AppOwnerTodos>(`/api/subjects?view=${view}`);
      if (mine !== ticket) return;
      const was = data && JSON.stringify([data.zone, data.today, data.todos]);
      data = result;
      if (was !== JSON.stringify([result.zone, result.today, result.todos])) draw(result);
    } catch (error) { if (mine === ticket) status.textContent = subjectError(error); }
  }
  const draw = (result: AppOwnerTodos) => list.replaceChildren(...(result.todos.length ? result.todos.map(row => edit(row, result.zone, result.today)) : [note(t("ownerEmpty"))]));
  localize(() => {
    title.replaceChildren(icon("list-checks", 16), t("myTodos"));
    toggle.title = toggle.ariaLabel = t("ownerNew");
    tabButtons.forEach((btn, i) => { btn.textContent = t(tabs[i][1]); });
    input.placeholder = input.ariaLabel = t("ownerNew");
    add.textContent = t("ownerAdd");
    if (data) draw(data);
  });
  return { root, show(next: string | undefined) {
    if (!next || next === version) return;
    version = next;
    void load();
  } };
}
