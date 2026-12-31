/// <reference lib="dom" />
import { t } from "./i18n.ts";
import type { AppSubjectRow, AppSubjects } from "../../app/appSubjectsContract.ts";
import { button, note, panelButton, tag } from "./dom.ts";
import { pendingId, subject, subjectError, submitIntent } from "./reviewPanel.ts";

type Decision = AppSubjectRow["pending"][number];
interface Choices { decision: Decision; choices: Array<{ id: string; label: string; until: number }>; zone: string }
const atText = (at: number, zone: string) => new Intl.DateTimeFormat("sv-SE", { timeZone: zone, dateStyle: "short", timeStyle: "short" }).format(at);
async function move(decision: Decision, until: number | null) {
  const body = { op: "snooze", subjectKey: decision.subjectKey, version: decision.version, until };
  await subject("/api/subject", { ...body, requestId: await pendingId(decision.subjectKey, body) });
}

/** 按渲染时看到的版本关闭，避免网络延迟时误关同一任务的新问题。 */
export function dismissActions(subjectKey: string, version?: string): HTMLElement[] {
  if (!version) return [];
  const status = note("");
  status.setAttribute("role", "status");
  const close = button(t("close"), async () => {
    const body = { op: "dismiss", subjectKey, version };
    status.textContent = "";
    try {
      await submitIntent(subjectKey, body, requestId => subject("/api/subject", { ...body, requestId }));
    } catch (error) { status.textContent = subjectError(error); }
  }, { small: true, title: t("dismissNoticeHint") });
  return [close, status];
}

export function snoozeButton(cardId: string): HTMLElement {
  const { trigger, panel } = snoozePicker(cardId);
  return tag("div", "lab-snooze", {}, trigger, panel);
}

export function snoozePicker(cardId: string, opened?: () => void) {
  const box = tag("div", "lab-review-fields lab-snooze-options");
  let request = 0;
  return panelButton(t("snoozeLater"), "clock-3", box, () => {
    opened?.();
    const current = ++request, status = note("");
    status.setAttribute("role", "status");
    const visible = () => current === request && box.isConnected && !box.hidden;
    box.replaceChildren(note(t("snoozeChecking")));
    void subject<Choices>(`/api/subjects?view=snoozeOptions&cardId=${encodeURIComponent(cardId)}`).then(({ decision, choices, zone }) => {
      if (!visible()) return;
      const pick = localStorage.getItem("xuanwu-last-snooze");
      const ordered = [...choices].sort((a, b) => Number(b.id === pick) - Number(a.id === pick));
      const pickTime = async (until: number, key: string) => {
        try { await move(decision, until); localStorage.setItem("xuanwu-last-snooze", key); }
        catch (error) { status.textContent = subjectError(error); }
      };
      const wall = tag("input", "ds-input", { type: "datetime-local", "aria-label": t("snoozeWallTime", zone) });
      box.replaceChildren(...(decision.expiresAt ? [note(t("snoozeLatest", atText(decision.expiresAt, zone)))] : []),
        tag("div", "lab-actions", {}, ...ordered.map(one => button(one.label, () => pickTime(one.until, one.id), { title: atText(one.until, zone), small: true }))),
        tag("div", "lab-actions", {}, wall, button(t("snoozeSetTime"), async () => {
          const [day, time] = wall.value.split("T");
          if (!day || !time) { status.textContent = t("snoozeNeedsTime"); return; }
          try {
            const got = await subject<{ at: number }>(`/api/subjects?view=wallTime&day=${encodeURIComponent(day)}&time=${encodeURIComponent(time)}`);
            await pickTime(got.at, "custom");
          } catch (error) { status.textContent = subjectError(error); }
        }, { small: true })), status);
    }).catch(error => { if (visible()) box.replaceChildren(note(subjectError(error))); });
  });
}

export function snoozedSubjectsPanel() {
  const body = tag("div", "lab-review-body"),
    root = tag("section", "lab-home-box", {}, tag("header", "", {}, tag("h2", "ds-mono-label", {}, t("snoozeHidden"))), body);
  root.hidden = true;
  let version: string | undefined;
  return { root, show(next?: string) {
    if (!next || version === next) return;
    version = next;
    void subject<AppSubjects>("/api/subjects?view=snoozed").then(snapshot => {
      if (version !== next) return;
      const rows = snapshot.rows.flatMap(row => row.pending.map(decision => ({ row, decision })));
      root.hidden = !rows.length;
      body.replaceChildren(...rows.map(({ row, decision }) => {
        const status = note("");
        return tag("div", "", {}, note(decision.question || row.title),
          button(t("snoozeRestore"), async () => {
            try { await move(decision, null); }
            catch (error) { status.textContent = subjectError(error); }
          }, { small: true }), status);
      }));
    }).catch(() => { if (version === next) version = undefined; });
  } };
}
