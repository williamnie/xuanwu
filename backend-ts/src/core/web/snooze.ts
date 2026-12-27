/// <reference lib="dom" />
import type { AppSubjectRow, AppSubjects } from "../../app/appSubjectsContract.ts";
import { button, note, tag } from "./dom.ts";
import { pendingId, subject, subjectError } from "./reviewPanel.ts";

type Decision = AppSubjectRow["pending"][number];
interface Choices { decision: Decision; choices: Array<{ id: string; label: string; until: number }>; zone: string }
const atText = (at: number, zone: string) => new Intl.DateTimeFormat("sv-SE", { timeZone: zone, dateStyle: "short", timeStyle: "short" }).format(at);
async function move(decision: Decision, until: number | null) {
  const body = { op: "snooze", subjectKey: decision.subjectKey, version: decision.version, until };
  await subject("/api/subject", { ...body, requestId: await pendingId(decision.subjectKey, body) });
}

export function snoozeButton(cardId: string): HTMLElement {
  const box = tag("div", "lab-review-fields"), details = tag("details", "", {}, tag("summary", "lab-home-name", {}, "稍后"), box);
  const status = note("");
  status.setAttribute("role", "status");
  details.ontoggle = () => {
    if (!details.open) return;
    box.replaceChildren(note("正在核对期限…"));
    void subject<Choices>(`/api/subjects?view=snoozeOptions&cardId=${encodeURIComponent(cardId)}`).then(({ decision, choices, zone }) => {
      if (!details.isConnected || !details.open) return;
      const pick = localStorage.getItem("xuanwu-last-snooze");
      const ordered = [...choices].sort((a, b) => Number(b.id === pick) - Number(a.id === pick));
      const pickTime = async (until: number, key: string) => {
        try { await move(decision, until); localStorage.setItem("xuanwu-last-snooze", key); }
        catch (error) { status.textContent = subjectError(error); }
      };
      const wall = tag("input", "ds-input", { type: "datetime-local", "aria-label": `自选时间 · ${zone}` });
      box.replaceChildren(...(decision.expiresAt ? [note(`最晚到 ${atText(decision.expiresAt, zone)}`)] : []),
        tag("div", "lab-actions", {}, ...ordered.map(one => button(one.label, () => pickTime(one.until, one.id), { title: atText(one.until, zone), small: true }))),
        tag("div", "lab-actions", {}, wall, button("定这个时间", async () => {
          const [day, time] = wall.value.split("T");
          if (!day || !time) { status.textContent = "请选一个时间。"; return; }
          try {
            const got = await subject<{ at: number }>(`/api/subjects?view=wallTime&day=${encodeURIComponent(day)}&time=${encodeURIComponent(time)}`);
            await pickTime(got.at, "custom");
          } catch (error) { status.textContent = subjectError(error); }
        }, { small: true })), status);
    }).catch(error => box.replaceChildren(note(subjectError(error))));
  };
  return details;
}

export function snoozedSubjectsPanel() {
  const body = tag("div", "lab-review-body"),
    root = tag("section", "lab-home-box", {}, tag("header", "", {}, tag("h2", "ds-mono-label", {}, "过会儿再说的")), body);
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
          button("提前拿回", async () => {
            try { await move(decision, null); }
            catch (error) { status.textContent = subjectError(error); }
          }, { small: true }), status);
      }));
    }).catch(() => { if (version === next) version = undefined; });
  } };
}
