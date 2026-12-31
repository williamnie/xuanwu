/// <reference lib="dom" />
import { locale, t } from "./i18n.ts";
import type { RunStep, RunSteps } from "../packages/codeSteps.ts";
import type { IssueRun } from "../packages/issues/runs.ts";
import { button, clockText, code, dayText, icon, note, prose, tag } from "./dom.ts";

export type LoadSteps = (issue: number, job: string) => Promise<RunSteps | { problem: string }>;
const STATE = { running: "runRunning", done: "runDone", failed: "runFailed", stopped: "runStopped", deferred: "runDeferred" } as const;
const TONE: Record<string, string> = { running: "running", done: "ok", failed: "error" };
/** 点开着的、还在跑的那次，隔这么久再拿一回。 */
const AGAIN = 10_000;

function fold(words: string, state: string, ...kids: Node[]): HTMLElement {
  return tag("details", "lab-did", {}, tag("summary", "", {}, icon("chevron-right", 13), tag("span", "", {}, words), state ? tag("span", "ds-status-pill", { "data-tone": "error" }, state) : null), ...kids);
}
function step(one: RunStep): HTMLElement {
  const body = one.kind === "said" ? prose(one.text)
    : one.kind === "task" ? fold(t("stepTask"), "", prose(one.text))
    : one.kind === "ran" ? fold(one.text.split("\n")[0], one.ok === false ? t("stepFailed") : "", code(one.out ? `$ ${one.text}\n\n${one.out}` : `$ ${one.text}`))
    : tag("p", "lab-note", {}, `${t(one.kind === "edited" ? "stepEdited" : "stepUsed")} `, tag("code", "", {}, one.text.split("\n").join(t("listSeparator"))));
  return tag("div", "lab-step", { "data-kind": one.kind }, tag("time", "ds-mono-label", {}, one.at ? clockText(one.at) : ""), body);
}

interface Row { root: HTMLElement; words: HTMLElement; pill: HTMLElement; list: HTMLElement; state: string; asked: number; drawn: string; good: boolean }
/** 一张单派出去过的每一次，点开看它一步步做了什么。详情重画时这里原样留着，展开的不会合上。 */
export function runsPanel(load: LoadSteps): { show(issue: number, runs: IssueRun[]): HTMLElement | null } {
  let issue = 0, language = "", rows = new Map<string, Row>();

  async function fetchSteps(job: string, row: Row): Promise<void> {
    const mine = issue, asked = row.asked = Date.now();
    const got = await load(mine, job);
    if (mine !== issue || asked !== row.asked) return;
    const text = JSON.stringify(got);
    if (text === row.drawn) return;
    const { list } = row, opened = new Set([...list.querySelectorAll("details[open]")].map(node => node.closest<HTMLElement>(".lab-step")?.dataset.key));
    // 停在底下的跟着往下走，翻上去看的不动。
    const low = !row.drawn || list.scrollHeight - list.scrollTop - list.clientHeight < 40, top = list.scrollTop;
    row.drawn = text;
    row.good = !("problem" in got);
    if ("problem" in got) list.replaceChildren(note(got.problem || t("runMissing")));
    else list.replaceChildren(...(got.cut ? [note(t("earlierSteps", got.cut))] : []), ...(got.steps.length ? got.steps.map((one, i) => {
      const node = step(one);
      node.dataset.key = String(got.cut + i);
      if (opened.has(node.dataset.key)) node.querySelector("details")!.open = true;
      return node;
    }) : [note(t("noSteps"))]));
    list.scrollTop = low ? list.scrollHeight : top;
  }
  setInterval(() => {
    if (document.hidden) return;
    for (const [job, row] of rows) if (row.state === "running" && row.root.isConnected && (row.root as HTMLDetailsElement).open && Date.now() - row.asked >= AGAIN) void fetchSteps(job, row);
  }, 1000);
  function add(job: string): Row {
    const words = tag("span"), pill = tag("span", "ds-status-pill"), list = tag("div", "lab-steps", { tabindex: "0" }, note(t("loadingRun")));
    const details = tag("details", "lab-did lab-run", {}, tag("summary", "", {}, icon("chevron-right", 13), words, pill), list,
      tag("div", "lab-actions", {}, button(t("refreshRun"), () => fetchSteps(job, row), { small: true })));
    const row: Row = { root: details, words, pill, list, state: "", asked: 0, drawn: "", good: false };
    list.ariaLabel = `${t("runs")} ${job}`;
    details.ontoggle = () => { if (details.open && (!row.good || row.state === "running")) void fetchSteps(job, row); };
    return row;
  }
  return { show(next, runs) {
    if (next !== issue || language !== locale()) { issue = next; language = locale(); rows = new Map(); }
    // 挪动节点会把里面的滚动位置清掉，挪完放回去。
    const tops = [...rows.values()].map(({ list }) => [list, list.scrollTop] as const);
    queueMicrotask(() => { for (const [list, top] of tops) list.scrollTop = top; });
    if (!runs.length) return null;
    return tag("section", "lab-section", {}, tag("h2", "ds-mono-label", {}, t("runs")), ...[...runs].reverse().map((one, index) => {
      const known = rows.get(one.job), row = known ?? add(one.job);
      rows.set(one.job, row);
      const before = row.state;
      row.state = one.state;
      const role = one.role ? t(one.role === "review" ? "reviewTitle" : "issueAuthor") : "";
      const pastFailure = index > 0 && !!one.role && one.state === "failed";
      row.words.textContent = [one.job, role, `${dayText(one.at)} ${clockText(one.at)}`].filter(Boolean).join(" · ");
      row.pill.textContent = t(pastFailure ? "pastFailure" : STATE[one.state as keyof typeof STATE] ?? "runGone");
      row.pill.dataset.tone = pastFailure ? "idle" : TONE[one.state] ?? "idle";
      const open = (row.root as HTMLDetailsElement).open;
      if (known && open && before !== one.state) void fetchSteps(one.job, row);
      return row.root;
    }));
  } };
}
