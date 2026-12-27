/// <reference lib="dom" />
import { button, note, tag } from "./dom.ts";
import { localize, t } from "./i18n.ts";
import { pendingId, subject, subjectError } from "./reviewPanel.ts";

export function takeoverRequestPanel(subjectKey: string, version: () => string | undefined, go: (route: string) => void) {
  const root = tag("details", "lab-turn", {}, tag("summary", "lab-home-name", {}, t("takeoverEdit")));
  const instruction = tag("textarea", "ds-input", { rows: "3", maxlength: "2000" }), status = note("");
  status.setAttribute("role", "status");
  let bound = "";
  instruction.oninput = () => { if (!instruction.value.trim()) bound = ""; else bound ||= version() ?? ""; };
  const send = button(t("takeoverRequest"), async () => {
    if (!instruction.value.trim()) { status.textContent = t("takeoverRequired"); return; }
    status.textContent = "";
    try {
      if (!bound || bound !== version()) { status.textContent = t("sessionReplyChanged"); return; }
      const payload = { op: "takeover", subjectKey, version: bound, instruction: instruction.value.trim() };
      const result = await subject<{ result: { todoId: number } }>("/api/subject", { ...payload, requestId: await pendingId(subjectKey, payload) });
      if (root.isConnected) go(`takeover/${result.result.todoId}`);
    } catch (error) { status.textContent = subjectError(error); }
  }, { small: true });
  root.append(tag("div", "lab-review-fields", {}, tag("label", "lab-field", {},
    tag("span", "ds-mono-label", {}, t("takeoverInstruction")), instruction), note(t("takeoverDevice")), tag("div", "lab-actions", {}, send), status));
  return root;
}

interface TakeoverView { state: string; stage: "proposed" | "waiting" | "editing"; instruction: string; sessionKey: string; known: string; action?: string; job?: string }
const stages = { proposed: "takeoverProposed", waiting: "takeoverWaiting", editing: "takeoverStarted" } as const;

export function takeoverResultPanel(version: () => string | undefined, go: (route: string) => void, stop: (ref: string) => Promise<unknown>) {
  const root = tag("section", "lab-home"), body = tag("article", "lab-home-box");
  const title = tag("h1"), back = button("", async () => go(""), { small: true });
  root.append(tag("header", "lab-home-head", {}, title, back), body);
  localize(() => { title.textContent = t("takeoverEdit"); back.textContent = t("home"); });
  let last = "", generation = 0;
  function show(_view: unknown, id: string) {
    const key = `${id}:${version() ?? ""}`;
    if (!/^[1-9]\d*$/.test(id) || key === last) return;
    last = key;
    const mine = ++generation;
    void subject<TakeoverView>(`/api/subjects?view=takeover&key=todo:${id}`).then(task => {
      if (mine !== generation) return;
      body.replaceChildren(tag("header", "", {}, tag("h2", "", {}, `T${id}`),
        note(task.state === "stopped" ? t("followupStopped") : task.state === "done" ? t("followupDone") : t(stages[task.stage]))),
      tag("div", "lab-review-body", {}, note(task.instruction), task.known && (task.state !== "open" || task.stage !== "proposed") ? note(task.known) : null,
        task.state === "open" && task.stage === "proposed" ? note(t("takeoverDevice")) : null,
        tag("div", "lab-actions", {}, button(t("watchSource"), async () => go(`remote/${encodeURIComponent(task.sessionKey)}`), { small: true }),
          task.state === "open" ? button(t("stop"), () => stop(`T${id}`), { small: true }) : null)));
    }).catch(error => {
      if (mine === generation) body.replaceChildren(note(subjectError(error)), button(t("tryAgain"), async () => { last = ""; show(undefined, id); }, { small: true }));
    });
  }
  return { root, side: tag("div"), open: () => false, show };
}
