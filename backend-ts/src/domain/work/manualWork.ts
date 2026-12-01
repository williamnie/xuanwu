import { issueBodySections } from "../../pi/issues/issuePlanningBody.ts";
import { bt } from "../../i18n/text.ts";

type WorkExecutionInput = { title?: string; goal?: string; description?: string; manual_execution_only?: boolean };

// 兼容已有任务的明确标题标记和 Issue planning 合同。来源为手动创建、正文提到验收，都不等于人工任务。
export function isManualWork(work?: WorkExecutionInput | null): boolean {
  if (!work) return false;
  if (work.manual_execution_only === true) return true;
  const body = work.goal ?? work.description ?? "";
  const title = work.title?.trim() || body.trimStart().split("\n", 1)[0] || "";
  if (/^(?:人工(?:验收|任务)?|需要人工|manual (?:acceptance|task))\s*[:：]/i.test(title)) return true;
  if (!/人工验收|manual acceptance/i.test(body)) return false;
  const headings = new Set(issueBodySections(body).map(section => section.heading.toLowerCase()));
  return (headings.has("人工验收") || headings.has("manual acceptance"))
    && (headings.has("一句话目标") || headings.has("goal"))
    && (headings.has("做什么") || headings.has("scope"))
    && (headings.has("依赖") || headings.has("dependencies"))
    && !headings.has("自动验证") && !headings.has("automated validation");
}

export const MANUAL_WORK_QUEUE_MESSAGE = () => (bt("b.domain.work.manualWork.1"));

export class ManualWorkQueueError extends Error {
  constructor() { super(MANUAL_WORK_QUEUE_MESSAGE()); }
}

export function assertAutomaticWork(work: WorkExecutionInput): void {
  if (isManualWork(work)) throw new ManualWorkQueueError();
}
