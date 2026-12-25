import type { Coder, Step } from "./code.ts";

export interface CoderSettings { /** 没点名时先用谁。 */ prefer?: string; codex?: { model?: string; effort?: string }; claude?: { model?: string } }

/** 这台电脑上装了的，都用主人自己的登录和设置。模型不另外写，就跟主人平时用的一样。 */
export function coders(settings: CoderSettings = {}): Coder[] {
  const { codex = {}, claude = {} } = settings;
  const all: Coder[] = [
    { id: "codex", name: "Codex", read: codexStep, argv: ({ thread, mode }) => ["codex", "exec", "--json", "--skip-git-repo-check",
      ...(mode === "look" ? ["--sandbox", "read-only"] : ["--dangerously-bypass-approvals-and-sandbox"]),
      ...(codex.model ? ["-m", codex.model] : []), ...(codex.effort ? ["-c", `model_reasoning_effort=${JSON.stringify(codex.effort)}`] : []), ...(thread ? ["resume", thread] : []), "-"] },
    { id: "claude", name: "Claude", read: claudeStep, argv: ({ thread, mode }) => ["claude", "-p", "--output-format", "stream-json", "--verbose",
      ...(mode === "look" ? ["--permission-mode", "dontAsk", "--tools", "Read,Grep,Glob", "--strict-mcp-config"] : ["--permission-mode", "bypassPermissions"]),
      ...(claude.model ? ["--model", claude.model] : []), ...(thread ? ["--resume", thread] : [])] },
  ];
  return all.filter(one => Bun.which(one.id)).sort((a, b) => Number(b.id === settings.prefer) - Number(a.id === settings.prefer));
}

function parse(line: string): Record<string, any> | undefined {
  if (!line.startsWith("{")) return undefined;
  try { return JSON.parse(line); } catch { return undefined; }
}

/** Codex 吐出来的一行事件，挑出我们要的。 */
export function codexStep(line: string): Step {
  const event = parse(line);
  if (!event) return {};
  const { item, usage } = event;
  if (event.type === "thread.started") return { thread: event.thread_id };
  if (event.type === "turn.failed" || event.type === "error") return { problem: String(event.error?.message ?? event.message ?? "Codex 出错了").slice(0, 500) };
  if (event.type === "turn.completed") return { problem: "", used: { input: (usage?.input_tokens ?? 0) - (usage?.cached_input_tokens ?? 0), cached: usage?.cached_input_tokens ?? 0, output: usage?.output_tokens ?? 0, calls: 1 } };
  if (item?.type === "agent_message" && event.type === "item.completed") return { said: item.text };
  if (item?.type !== "command_execution") return {};
  return event.type === "item.started" ? { command: item.command } : event.type === "item.completed" ? { ran: { command: item.command, code: item.exit_code } } : {};
}

/** Claude Code 吐出来的一行事件。 */
export function claudeStep(line: string): Step {
  const event = parse(line);
  if (!event || event.parent_tool_use_id) return {};
  if (event.type === "system" && event.subtype === "init") return { thread: event.session_id };
  if (event.type === "result") {
    const { usage } = event, said = typeof event.result === "string" && event.result ? event.result : undefined;
    return { problem: event.is_error ? (said ?? `Claude 出错了（${event.subtype}）`).slice(0, 500) : "", ...(said && !event.is_error ? { said } : {}),
      used: { input: (usage?.input_tokens ?? 0) + (usage?.cache_creation_input_tokens ?? 0), cached: usage?.cache_read_input_tokens ?? 0, output: usage?.output_tokens ?? 0, calls: 1 } };
  }
  if (event.type !== "assistant") return {};
  const parts = (event.message?.content ?? []) as Array<Record<string, any>>;
  const said = parts.filter(part => part.type === "text").map(part => part.text).join("\n").trim();
  const command = parts.find(part => part.type === "tool_use" && part.name === "Bash")?.input?.command;
  return { ...(said ? { said } : {}), ...(command ? { command: String(command) } : {}) };
}
