/// <reference lib="dom" />
import { button, clockText, code, dayText, note, tag } from "./dom.ts";
import { t } from "./i18n.ts";
import { subject, subjectError, submitIntent } from "./reviewPanel.ts";
import type { State } from "./state.ts";

export type UnknownDisposition = "open" | "folded" | "handled";

export interface UnknownActionRow {
  subjectKey: string;
  version: string;
  ref: string;
  title: string;
  at: number;
  disposition: UnknownDisposition;
}

export interface MergedUnknownAction {
  subjectKey?: string;
  version?: string;
  ref: string;
  title: string;
  at?: number;
  disposition: UnknownDisposition;
  text: string;
  note: string;
  cause: string;
}

export function mergeUnknownActions(
  waiting: State["waiting"],
  rows?: UnknownActionRow[],
): { open: MergedUnknownAction[]; quiet: MergedUnknownAction[] } {
  const byRef = new Map(waiting.filter(item => item.kind === "unclear").map(item => [item.ref, item]));
  const seen = new Set<string>();
  const open: MergedUnknownAction[] = [];
  const quiet: MergedUnknownAction[] = [];
  for (const row of rows ?? []) {
    seen.add(row.ref);
    const live = byRef.get(row.ref);
    const merged: MergedUnknownAction = {
      subjectKey: row.subjectKey,
      version: row.version,
      ref: row.ref,
      title: row.title || (live?.text.split("\n", 1)[0] ?? row.ref),
      at: row.at,
      disposition: row.disposition,
      text: live?.text ?? row.title,
      note: live?.note ?? "",
      cause: live?.cause ?? "",
    };
    if (row.disposition === "open") open.push(merged);
    else quiet.push(merged);
  }
  for (const item of byRef.values()) {
    if (seen.has(item.ref)) continue;
    const first = item.text.split("\n", 1)[0] || item.ref;
    open.push({
      ref: item.ref,
      title: first,
      disposition: "open",
      text: item.text,
      note: item.note,
      cause: item.cause,
    });
  }
  return { open, quiet };
}

export async function fetchUnknownActions(): Promise<UnknownActionRow[] | undefined> {
  try {
    const data = await subject<{ rows?: UnknownActionRow[] }>("/api/subjects?view=unknownActions");
    return Array.isArray(data.rows) ? data.rows : [];
  } catch {
    return undefined;
  }
}

export async function ackUnknownAction(
  subjectKey: string,
  version: string,
  reason: UnknownDisposition,
): Promise<unknown> {
  const body = { op: "ackUnknown", subjectKey, version, reason };
  return await submitIntent(subjectKey, body, requestId =>
    subject("/api/subject", { ...body, requestId }),
  );
}

/** 未知回执项只展示摘要、按需展开正文与依据、支持收起或人工接手，绝不提供重发按钮。 */
export function unknownActionCard(
  item: MergedUnknownAction,
  onChanged?: () => void,
): HTMLElement {
  const [first, ...rest] = item.text.split("\n");
  const title = item.title || first || item.ref;
  const meta = [
    t("unknownChecking"),
    item.ref,
    item.at ? `${dayText(item.at)} ${clockText(item.at)}` : "",
  ].filter(Boolean).join(" · ");
  const status = note("");
  status.setAttribute("role", "status");
  const tagNote = item.disposition === "folded"
    ? note(t("unknownFoldedTag"))
    : item.disposition === "handled"
      ? note(t("unknownHandledTag"))
      : null;

  const evidenceKids = [
    rest.length ? code(rest.join("\n")) : null,
    item.cause ? note(item.cause) : null,
    item.note ? note(item.note) : null,
    note(t("unknownNoResendHint")),
  ];
  const details = tag("details", "request-source", {},
    tag("summary", "", {}, t("unknownDetailsToggle")),
    tag("div", "detail", {}, ...evidenceKids),
  );

  const act = (label: string, reason: UnknownDisposition) => button(label, async () => {
    if (!item.subjectKey || !item.version) return;
    status.textContent = "";
    try {
      await ackUnknownAction(item.subjectKey, item.version, reason);
      onChanged?.();
    } catch (error) {
      status.textContent = subjectError(error);
    }
  }, { small: true });

  const actions = item.subjectKey && item.version
    ? item.disposition === "open"
      ? [act(t("unknownFold"), "folded"), act(t("unknownHandled"), "handled")]
      : [act(t("unknownReopen"), "open")]
    : [];

  return tag("article", "ds-request-card lab-unknown-card", { "data-tone": "idle", "data-ref": item.ref },
    tag("span", "dot"),
    tag("div", "", {},
      tag("div", "kind", {}, meta),
      tag("div", "title", {}, title),
      tagNote,
      details,
      status,
    ),
    tag("div", "actions", {}, ...actions),
  );
}
