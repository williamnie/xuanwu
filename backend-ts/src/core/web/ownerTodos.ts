/// <reference lib="dom" />
import type { AppOwnerTodos, AppTodoChange } from "../../app/appSubjectsContract.ts";
import { button, icon, note, tag } from "./dom.ts";
import { pendingId, subject, subjectError } from "./reviewPanel.ts";
import { localize, t } from "./i18n.ts";

const tabs = [["today", "ownerToday"], ["upcoming", "ownerUpcoming"], ["undated", "ownerUndated"]] as const;
type View = typeof tabs[number][0];
type Row = AppOwnerTodos["todos"][number];
type Patch = AppTodoChange["patch"];
type Draft = { version: string; zone: string; name: string; day: string; time: string; repeat: Row["repeat"] };
const field = (text: string, input: HTMLElement) => tag("label", "lab-field", {}, tag("span", "ds-mono-label", {}, text), input);
const localStamp = (at: number, zone: string) => new Intl.DateTimeFormat("sv-SE", { timeZone: zone, dateStyle: "short", timeStyle: "short" })
  .format(at).replace(" ", "T");
// 以中枢给的日历日为准，不受这台电脑的时区和夏令时影响。
function tomorrow(today: string) {
  const day = new Date(today + "T00:00:00Z");
  day.setUTCDate(day.getUTCDate() + 1);
  return day.toISOString().slice(0, 10);
}

export function ownerTodosPanel(openWatch?: (id: number) => void) {
  const title = tag("h2", "ds-mono-label"), status = note(""), list = tag("div");
  status.setAttribute("role", "status");
  const choices = tag("div", "lab-actions");
  const drafts = new Map<string, Draft>();
  let view: View = "today", version = "", ticket = 0, data: AppOwnerTodos | undefined;
  let busy = false, openId: number | undefined;
  const entries = tabs.map(([name]) => newEntry(name));
  const toggle = tag("button", "ds-icon-btn", { type: "button", "aria-expanded": "false" }, icon("plus", 16));
  const setEntry = (show: boolean) => {
    toggle.setAttribute("aria-expanded", String(show));
    toggle.title = toggle.ariaLabel = t(view === "today" ? "ownerNew" : "ownerCreate");
    for (const { name, entry, input } of entries) {
      entry.hidden = !show || name !== view;
      if (!entry.hidden) input.focus();
    }
  };
  toggle.onclick = () => setEntry(!entries.some(one => !one.entry.hidden));
  const root = tag("section", "lab-home-box lab-owner", {}, tag("header", "", {}, title, choices), tag("div", "lab-review-body", {}, ...entries.map(one => one.entry), status, list));
  const tabButtons = tabs.map(([name, label]) => button(t(label), async () => {
    if (name !== view) {
      view = name;
      openId = undefined;
      setEntry(false);
    }
    await load();
  }, { small: true }));
  choices.append(...tabButtons, toggle);

  async function change(key: string, basis: string, patch: Patch, requestId?: string, submitted = drafts.get(key)) {
    if (busy) return false;
    busy = true;
    const payload = { op: "todo", subjectKey: key, version: basis, patch };
    try {
      await subject("/api/subject", { ...payload, requestId: requestId ?? await pendingId(key, payload) });
      status.textContent = "";
      // 只清掉这次操作带走的草稿。提交期间继续输入的文字仍留在页面里。
      const cleared = submitted !== undefined && drafts.get(key) === submitted && drafts.delete(key);
      openId = undefined;
      await load(cleared);
      return true;
    } catch (error) { status.textContent = subjectError(error); return false; }
    finally { busy = false; }
  }

  // 各组单独保留未提交的输入，切换日期不会把标题带到别的组。
  function newEntry(name: View) {
    const input = tag("input", "ds-input", { maxlength: "200" });
    const picker = name === "upcoming" ? tag("input", "ds-input", { type: "date", required: "" }) : null;
    let intent: { text: string; day: string | null; id: string } | undefined;
    async function create() {
      const text = input.value.trim();
      if (busy || view !== name || !text || !data || (picker && !picker.reportValidity())) return;
      const day = picker ? picker.value : name === "today" ? data.today : null;
      if (intent?.text !== text || intent.day !== day) intent = { text, day, id: crypto.randomUUID() };
      if (await change("todo:new", "0", { op: "create", title: text, day }, intent.id)) {
        if (input.value.trim() === text && (!picker || picker.value === day)) {
          input.value = "";
          if (picker) picker.value = picker.min;
          if (view === name) setEntry(false);
        }
        intent = undefined;
      }
    }
    input.onkeydown = (event) => { if (event.key === "Enter" && !event.isComposing) { event.preventDefault(); void create(); } };
    const add = button(t("ownerAdd"), create, { small: true });
    const entry = tag("div", "lab-actions", { hidden: "" }, input, picker, add);
    localize(() => {
      input.placeholder = input.ariaLabel = t(name === "today" ? "ownerNew" : "ownerTitle");
      if (picker) picker.title = picker.ariaLabel = t("ownerDay");
      add.textContent = t("ownerAdd");
    });
    return { name, entry, input, picker };
  }

  function edit(row: Row, zone: string, today: string) {
    const name = tag("input", "ds-input", { maxlength: "200", value: row.title });
    const day = tag("input", "ds-input", { type: "date", value: row.day ?? "" });
    const time = tag("input", "ds-input", { type: "datetime-local", value: row.remindAt ? localStamp(row.remindAt, zone) : "" });
    const original = time.value;
    const repeat = tag("select", "ds-input", {}, ...[["", t("ownerNoRepeat")], ["daily", t("daily")], ["weekly", t("weekly")], ["monthly", t("monthly")]].map(([key, label]) =>
      tag("option", "", { value: key, ...((row.repeat ?? "") === key ? { selected: "" } : {}) }, label)));
    const draft = drafts.get(row.subjectKey);
    const current = draft && draft.version === row.version && draft.zone === zone;
    const marker = tag("span", "lab-note", { hidden: "" }, " · " + t("ownerUnsaved"));
    if (current) {
      name.value = draft.name;
      day.value = draft.day;
      time.value = draft.time;
      repeat.value = draft.repeat ?? "";
      marker.hidden = false;
    }
    const remember = () => {
      const dirty = name.value !== row.title || day.value !== (row.day ?? "") || time.value !== original || repeat.value !== (row.repeat ?? "");
      marker.hidden = !dirty;
      if (dirty) drafts.set(row.subjectKey, { version: row.version, zone, name: name.value, day: day.value, time: time.value, repeat: (repeat.value || null) as Row["repeat"] });
      else drafts.delete(row.subjectKey);
    };
    for (const control of [name, day, time, repeat]) control.oninput = control.onchange = remember;
    const pane = tag("details", "", {}, tag("summary", "lab-home-name", {}, row.title, marker), tag("div", "lab-review-fields", {},
      draft && !current && note([t("ownerChanged"), draft.name, draft.day, draft.time, draft.time && draft.zone, draft.repeat && t(draft.repeat)].filter(Boolean).join(" · ")),
      field(t("ownerTitle"), name), field(t("ownerDay"), day), field(t("ownerReminderZone", zone), time), field(t("ownerRepeat"), repeat),
      tag("div", "lab-actions", {},
        button(t("save"), async () => {
          const submitted = drafts.get(row.subjectKey);
          const fields = { title: name.value, day: day.value || null, repeat: (repeat.value || null) as Row["repeat"] };
          let remindAt: number | null | undefined;
          if (time.value !== original) {
            if (!time.value) remindAt = null;
            else {
              const [when, point] = time.value.split("T");
              try { remindAt = (await subject<{ at: number }>(`/api/subjects?view=wallTime&day=${encodeURIComponent(when)}&time=${encodeURIComponent(point)}`)).at; }
              catch (error) { status.textContent = subjectError(error); return; }
            }
          }
          await change(row.subjectKey, row.version, { op: "edit", ...fields, ...(remindAt !== undefined ? { remindAt } : {}) }, undefined, submitted);
        }, { small: true }),
        button(t("ownerDelegate"), () => change(row.subjectKey, row.version, { op: "delegate" }), { small: true }),
        button(row.linked ? t("ownerRemoveStep") : t("ownerRemove"), () => change(row.subjectKey, row.version, { op: "remove", ...(row.linked ? { scope: "step" } : {}) }), { small: true }),
      )));
    pane.open = row.id === openId || !!draft;
    pane.ontoggle = () => { if (pane.open) openId = row.id; else if (openId === row.id) openId = undefined; };
    const complete = button("", () => change(row.subjectKey, row.version, { op: "complete" }), { icon: "square", title: t("ownerComplete") });
    complete.className = "ds-icon-btn lab-check";
    complete.ariaLabel = t("ownerComplete") + " " + row.title;
    return tag("div", "lab-row", {}, complete,
      tag("div", "lab-row-main", {}, pane, note([row.day === today ? "" : row.day ?? t("ownerUndated"), row.remindAt ? t("ownerReminderAt", localStamp(row.remindAt, zone).slice(11)) : "",
        row.nudge ? t("todoNudge") : ""].filter(Boolean).join(" · "))),
      row.watch && openWatch ? button(t("watchOpen"), async () => openWatch(row.id), { small: true }) : null);
  }

  async function load(redraw = false) {
    const mine = ++ticket;
    tabButtons.forEach((btn, i) => btn.setAttribute("aria-pressed", String(tabs[i][0] === view)));
    try {
      const result = await subject<AppOwnerTodos>(`/api/subjects?view=${view}`);
      if (mine !== ticket) return;
      const was = data && JSON.stringify([data.zone, data.today, data.todos]);
      data = result;
      for (const { picker } of entries) if (picker) {
        picker.min = tomorrow(result.today);
        if (!picker.value || picker.value < picker.min) picker.value = picker.min;
      }
      if (redraw || was !== JSON.stringify([result.zone, result.today, result.todos])) draw(result);
    } catch (error) { if (mine === ticket) status.textContent = subjectError(error); }
  }
  const draw = (result: AppOwnerTodos) => list.replaceChildren(...(result.todos.length ? result.todos.map(row => edit(row, result.zone, result.today)) : [note(t("ownerEmpty"))]));
  localize(() => {
    title.replaceChildren(icon("list-checks", 16), t("myTodos"));
    toggle.title = toggle.ariaLabel = t(view === "today" ? "ownerNew" : "ownerCreate");
    tabButtons.forEach((btn, i) => { btn.textContent = t(tabs[i][1]); });
    if (data) draw(data);
  });
  return { root, toggle, show(next: string | undefined) {
    if (!next || next === version) return;
    version = next;
    void load();
  } };
}
