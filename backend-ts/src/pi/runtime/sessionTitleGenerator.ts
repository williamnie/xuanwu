import { BrainModelStoppedError, createBrainModel } from "../brain/brainModel.ts";
import type { RunnerDatabase } from "../../db/database.ts";
import { getIssue } from "../../db/repositories/issues.ts";
import { getPiSupervisor } from "../../db/repositories/pi.ts";
import { getProject } from "../../db/repositories/projects.ts";
import { appLanguage } from "../../i18n/language.ts";
import type { CodexThreadTitleInput } from "../../providers/codex/threadNaming.ts";
import { parseSessionTitle, sessionTitleSystemPrompt, sessionTitleDate, sessionTitleTimeZone } from "./sessionTitlePrompt.ts";

/** 经统一入口直接调用模型一次；不创建 AgentSession 或挂载任何工具。 */
export async function generateSessionTitle(db: RunnerDatabase, input: CodexThreadTitleInput, signal: AbortSignal): Promise<string | null> {
  if (input.issueId !== undefined && (!Number.isSafeInteger(input.issueId) || input.issueId <= 0)) return null;
  const issue = input.issueId === undefined ? null : getIssue(db, input.issueId);
  if (input.issueId !== undefined && !issue) return null;
  const timeZone = issue ? null : sessionTitleTimeZone();
  const titleDate = issue ? null : sessionTitleDate(input.thread.createdAt, timeZone);
  const titlePrefix = issue ? `#${issue.id}` : titleDate;
  const agent = getPiSupervisor(db);
  if (!titlePrefix || !agent?.model_provider || !agent.model_id || signal.aborted) return null;
  const project = input.projectId ? getProject(db, input.projectId) : null;
  // Issue 使用原始标题和正文，避免把执行器提示词、生命周期说明等当成任务主题。
  const content = issue ? `${issue.title}\n\n${issue.description}` : input.prompt;
  if (!content.trim()) return null;
  // 每次生成读取持久化语言；同一次请求的 Prompt 和校验使用同一快照。
  const language = appLanguage(db);
  const context = {
    language,
    timeZone,
    titleDate,
    titlePrefix,
    currentTitle: typeof input.thread.name === "string" ? input.thread.name : "",
    projectName: project?.name ?? "",
    conversationContent: content.slice(0, 12_000)
  };
  // 统一入口（pi/brain/brainModel.ts）：仍用 Pi Supervisor 的对话模型，参数与原先一致。
  let text: string;
  try {
    const response = await createBrainModel(db, "session_title", {
      pick: () => ({ model_provider: agent.model_provider, model_id: agent.model_id }),
      cwd: input.cwd, maxTokens: 1024, reasoning: "minimal", maxRetries: 0, timeoutMs: 20_000
    })({
      systemPrompt: sessionTitleSystemPrompt(language), userPrompt: JSON.stringify(context),
      schema: {}, schemaId: "session.title", attempt: 1, signal
    });
    text = typeof response.output === "string" ? response.output : "";
  } catch (error) {
    // 原先模型没答完（stopReason 不是 stop，包括 aborted）时返回 null；其他错误照旧抛出。
    if (error instanceof BrainModelStoppedError) return null;
    throw error;
  }
  if (signal.aborted) return null;
  return parseSessionTitle(text, context);
}
