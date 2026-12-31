/// <reference lib="dom" />
import { button, clockText, dayText, note, tag } from "./dom.ts";
import { t } from "./i18n.ts";
import { subject, subjectError, submitIntent } from "./reviewPanel.ts";
import type { SubjectNotice } from "./subjectNotices.ts";

export type SessionCorrectionReason = "handled" | "unneeded" | "notMine" | "ignore" | "delegate" | "undo";
export type ActiveCorrectionReason = Exclude<SessionCorrectionReason, "undo">;

export interface SessionCorrectionRow {
  subjectKey: string;
  version: string;
  reason: ActiveCorrectionReason;
  todoId?: number;
  title?: string;
  at?: number;
}

export interface SessionCorrectionResult {
  subjectKey: string;
  version: string;
  reason: SessionCorrectionReason;
  todoId?: number;
}

const REASONS: Array<[ActiveCorrectionReason, "sessionDelegate" | "sessionHandled" | "sessionUnneeded" | "sessionNotMine" | "sessionIgnore"]> = [
  ["delegate", "sessionDelegate"],
  ["handled", "sessionHandled"],
  ["unneeded", "sessionUnneeded"],
  ["notMine", "sessionNotMine"],
  ["ignore", "sessionIgnore"],
];

const REASON_LABELS: Record<ActiveCorrectionReason, "sessionReasonHandled" | "sessionReasonUnneeded" | "sessionReasonNotMine" | "sessionReasonIgnore" | "sessionReasonDelegate"> = {
  handled: "sessionReasonHandled",
  unneeded: "sessionReasonUnneeded",
  notMine: "sessionReasonNotMine",
  ignore: "sessionReasonIgnore",
  delegate: "sessionReasonDelegate",
};

/** 只有普通可关闭的 Agent 会话提醒才允许纠正；正式审批和未知动作不能隐藏。 */
export function canCorrectSession(notice: Pick<SubjectNotice, "key" | "session">, version?: string): boolean {
  return !!notice.session && !!version && !notice.key.startsWith("card:approval:");
}

export async function correctSession(
  subjectKey: string,
  version: string,
  reason: SessionCorrectionReason,
): Promise<SessionCorrectionResult> {
  const body = { op: "correctSession", subjectKey, version, reason };
  const raw = await submitIntent(subjectKey, body, requestId =>
    subject<{ result?: SessionCorrectionResult } & Partial<SessionCorrectionResult>>("/api/subject", { ...body, requestId }),
  );
  return raw.result ?? { subjectKey: raw.subjectKey ?? subjectKey, version: raw.version ?? version, reason: raw.reason ?? reason, todoId: raw.todoId };
}

export function sessionCorrectionActions(
  subjectKey: string,
  version: string,
  onDone?: (result: SessionCorrectionResult) => void,
): HTMLElement[] {
  const status = note("");
  status.setAttribute("role", "status");
  const buttons = REASONS.map(([reason, labelKey]) =>
    button(t(labelKey), async () => {
      status.textContent = "";
      try {
        const result = await correctSession(subjectKey, version, reason);
        onDone?.(result);
      } catch (error) {
        status.textContent = subjectError(error);
      }
    }, { small: true }),
  );
  return [...buttons, status];
}

export function sessionCorrectionsPanel(go: (path: string) => void) {
  const body = tag("div", "lab-review-body");
  const heading = tag("h2", "ds-mono-label", {}, t("sessionCorrectionsTitle"));
  const root = tag("section", "lab-home-box lab-corrections", {}, tag("header", "", {}, heading), body);
  root.hidden = true;
  let version: string | undefined;

  function renderRows(rows: SessionCorrectionRow[]) {
    heading.textContent = t("sessionCorrectionsTitle");
    root.hidden = !rows.length;
    body.replaceChildren(...rows.map(row => {
      const status = note("");
      status.setAttribute("role", "status");
      const meta = [
        t(REASON_LABELS[row.reason]),
        row.at ? `${dayText(row.at)} ${clockText(row.at)}` : "",
      ].filter(Boolean).join(" · ");
      const undo = button(t("sessionUndo"), async () => {
        status.textContent = "";
        try {
          await correctSession(row.subjectKey, row.version, "undo");
          version = undefined;
        } catch (error) {
          status.textContent = subjectError(error);
        }
      }, { small: true });
      // 委托会话生成的是普通待办（非 watch），跳首页定位到 T<id>，避免打开 watch 专用页 404。
      const openTodo = row.todoId ? button(t("watchOpen"), async () => go(`focus/T${row.todoId}`), { small: true }) : null;
      return tag("div", "lab-correction-row", {},
        tag("div", "lab-correction-main", {},
          tag("span", "lab-row-title", {}, row.title || row.subjectKey),
          note(meta),
        ),
        tag("div", "lab-actions", {}, openTodo, undo),
        status,
      );
    }));
  }

  return {
    root,
    show(next?: string) {
      if (!next) {
        version = undefined;
        root.hidden = true;
        return;
      }
      if (version === next) return;
      version = next;
      void subject<{ rows?: SessionCorrectionRow[] }>("/api/subjects?view=sessionCorrections").then(data => {
        if (version !== next) return;
        renderRows(Array.isArray(data.rows) ? data.rows : []);
      }).catch(() => {
        if (version === next) {
          version = undefined;
          root.hidden = true;
        }
      });
    },
  };
}
