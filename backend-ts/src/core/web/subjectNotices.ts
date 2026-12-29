import type { AppSubjectRow } from "../../app/appSubjectsContract.ts";

export interface SubjectNotice { key: string; title: string; question: string; session?: string }

/** 角标里还有插件送来的卡和待核对的交付。普通审批、提问、选版和看板已有各自的入口。 */
export function subjectNotices(rows: Pick<AppSubjectRow, "next" | "title" | "subjectKey" | "pending">[]): SubjectNotice[] {
  const notices: SubjectNotice[] = [];
  for (const row of rows) {
    if (row.next !== "decision") continue;
    const session = row.subjectKey.startsWith("session-card:") ? row.subjectKey.slice("session-card:".length) : undefined;
    for (const { subjectKey: key, question } of row.pending) {
      if (key.startsWith("card:") || /^delivery:[^:]+:prepare$/.test(key)) {
        notices.push({ key, title: row.title, question, ...(session ? { session } : {}) });
      }
    }
  }
  return notices;
}
