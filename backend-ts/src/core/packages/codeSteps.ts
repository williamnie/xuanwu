import { relative } from "node:path";
import { redactSensitiveText } from "../../util/redact.ts";
import { chunks, part, STUFFED } from "./sessions.ts";

/** 过程里的一步。task 是交代它的话，said 是它说的，ran 是跑的命令，edited 是改的文件，used 是用了别的工具。 */
export interface RunStep { at: number; kind: "task" | "said" | "ran" | "edited" | "used"; text: string; /** 命令的输出。 */ out?: string; /** 命令成没成，还不知道就没有。 */ ok?: boolean }
/** cut 是前面太长没带上的步数。 */
export interface RunSteps { steps: RunStep[]; cut: number }
export interface StepsAsk { agent: string; file: string; cwd: string; /** 这一次派活从什么时候到什么时候。没有的不限。 */ from?: number; to?: number }

const MOST = 200, TEXT = 4000, OUT = 2000;
type Row = Record<string, any>;
const clean = (text: unknown, max: number) => { const safe = redactSensitiveText(String(text ?? "")).trim(); return safe.length > max ? `${safe.slice(0, max)}…` : safe; };
/** 输出要紧的多半在最后。 */
const tail = (text: unknown) => { const safe = redactSensitiveText(String(text ?? "")).trim(); return safe.length > OUT ? `…${safe.slice(-OUT)}` : safe; };
const words = (content: unknown): string => typeof content === "string" ? content : Array.isArray(content) ? (content as Row[]).map(one => String(one.text ?? "")).filter(Boolean).join("\n") : "";
const inside = (path: string, cwd: string) => path.startsWith(`${cwd}/`) ? relative(cwd, path) : path;

function codex(row: Row, at: number, cwd: string): RunStep[] {
  // 同一句话它记两遍，只认这一种。
  if (row.type !== "event_msg" || row.payload?.type !== "item_completed") return [];
  const item = (row.payload.item ?? {}) as Row;
  switch (item.type) {
    case "UserMessage": return [{ at, kind: "task", text: clean(words(item.content), TEXT) }];
    case "AgentMessage": return [{ at, kind: "said", text: clean(words(item.content), TEXT) }];
    case "CommandExecution": {
      const command = Array.isArray(item.command) ? (/^-\w*c$/.test(String(item.command[1])) ? item.command[2] : item.command.join(" ")) : item.command;
      return [{ at, kind: "ran", text: clean(command, OUT), out: tail(item.aggregated_output), ...(typeof item.exit_code === "number" ? { ok: item.exit_code === 0 } : {}) }];
    }
    case "FileChange": return [{ at, kind: "edited", text: clean(Object.keys(item.changes as Row ?? {}).map(path => inside(path, cwd)).join("\n"), TEXT) }];
    case "Reasoning": return [];
    default: return [{ at, kind: "used", text: clean([item.kind ?? item.tool ?? item.type, item.query ?? item.path].filter(Boolean).join("："), 300) }];
  }
}

/** calls 记着还没等到结果的命令。 */
function claude(row: Row, at: number, cwd: string, calls: Map<string, RunStep>): RunStep[] {
  if (row.isMeta || row.isSidechain || (row.type !== "user" && row.type !== "assistant")) return [];
  const content: unknown = row.message?.content, parts = typeof content === "string" ? [{ type: "text", text: content }] : (content ?? []) as Row[];
  return parts.flatMap((one: Row): RunStep[] => {
    if (one.type === "text") return row.type === "user" && STUFFED.test(String(one.text)) ? [] : [{ at, kind: row.type === "user" ? "task" : "said", text: clean(one.text, TEXT) }];
    if (one.type === "tool_result") {
      const call = calls.get(String(one.tool_use_id));
      if (call) { call.ok = !one.is_error; call.out = tail(words(one.content)); calls.delete(String(one.tool_use_id)); }
      return [];
    }
    if (one.type !== "tool_use") return [];
    const input = (one.input ?? {}) as Row, path = input.file_path ?? input.notebook_path;
    if (one.name === "Bash") { const step: RunStep = { at, kind: "ran", text: clean(input.command, OUT) }; calls.set(String(one.id), step); return [step]; }
    if (path && /^(Edit|MultiEdit|Write|NotebookEdit)$/.test(String(one.name))) return [{ at, kind: "edited", text: inside(String(path), cwd) }];
    const what = Object.values(input).find(value => typeof value === "string");
    return [{ at, kind: "used", text: clean(what ? `${one.name}：${String(what).split("\n")[0]}` : one.name, 300) }];
  });
}

/** 读干活的 AI 自己存的对话，只留最后一段。文件能有几十兆，一块一块读，读着让别的事先办。 */
export async function readSteps({ agent, file, cwd, from = 0, to = Infinity }: StepsAsk): Promise<RunSteps> {
  const steps: RunStep[] = [], calls = new Map<string, RunStep>();
  let cut = 0;
  for await (const chunk of chunks(file, file.endsWith(".zst") ? part(file, "all") : undefined)) for (const line of chunk.split("\n")) {
    if (!line.startsWith("{") || (agent === "codex" && !line.includes('"item_completed"'))) continue;
    let row: Row;
    try { row = JSON.parse(line) as Row; } catch { continue; }
    const at = Date.parse(row.timestamp as string) || 0;
    if (at < from) continue;
    for (const step of agent === "codex" ? codex(row, at, cwd) : claude(row, at, cwd, calls)) {
      // 这次做完以后又有人交代，就是下一次派活，或者主人自己接着聊了。
      if (step.kind === "task" && at > to) return { steps, cut };
      if (!step.text) continue;
      steps.push(step);
      if (steps.length > MOST) { steps.shift(); cut++; }
    }
  }
  return { steps, cut };
}
