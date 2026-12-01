import type { AppRunEntry } from "./appContract.ts";
import { bt } from "../i18n/text.ts";
const obj = (v: unknown): Record<string, any> => (v && typeof v === "object" ? (v as Record<string, any>) : {});
const str = (v: unknown) => (typeof v === "string" ? v : "");
/** Display only: never rewrite persisted provider output. */
export function displayAgentText(text: string): string {
  const cleaned = text.replace(/^[ \t]*RUNNER_OUTCOME:[^\r\n]*(?:\r?\n|$)/gm, "");
  return cleaned === text ? text : cleaned.trimEnd();
}
export function displayCommand(command: string): string {
  const match = command.match(/^(?:\/[^\s]+\/)?(?:zsh|bash|sh)\s+-(?:lc|cl|c)\s+(["'])([\s\S]*)\1$/);
  if (!match) return command;
  return match[1] === "'" ? match[2]!.replace(/'"'"'/g, "'") : match[2]!.replace(/\\(["\\$`])/g, "$1");
}
/** Project persisted normalized Codex observations and Claude SDK/hook messages, not reasoning. */
export function projectRunLog(id: number, at: string, value: unknown): AppRunEntry[] {
  const body = obj(value),
    p = obj(body.payload);
  const raw = (() => {
    try {
      return obj(JSON.parse(str(body.raw_payload)));
    } catch {
      return {};
    }
  })();
  const item = obj(p.item ?? raw.item ?? body.item);
  const message = obj(p.message ?? body.message ?? raw.message);
  const blocks = Array.isArray(message.content) ? message.content : [];
  const key = str(p.item_id ?? item.id ?? message.id ?? raw.uuid) || `event:${id}`;
  const state = /failed|error/.test(str(body.status ?? item.status))
    ? "failed"
    : body.raw_method === "item/started"
      ? "running"
      : "completed";
  const base = { id: key, at, state } as const;
  const type = str(p.item_type ?? item.type ?? body.type);
  if (type === "reasoning") return [];
  if (type === "agentMessage" || (type === "message" && body.text)) {
    const text = displayAgentText(str(body.text ?? item.text));
    return text ? [{ ...base, kind: "agent", text }] : [];
  }
  if (type === "commandExecution" || (body.command && !blocks.length)) {
    const output = str(p.output_excerpt ?? item.aggregatedOutput ?? body.text);
    const code = p.exit_code ?? item.exitCode;
    const duration = p.duration_ms ?? item.durationMs;
    const summary = [
      state === "running"
        ? bt("b.app.runTimeline.1")
        : code === 0
          ? bt("b.app.runTimeline.2")
          : code != null
            ? bt("b.app.runTimeline.3", { code })
            : state === "failed"
              ? bt("b.app.runTimeline.4")
              : bt("b.app.runTimeline.5"),
      typeof duration === "number" && Number.isFinite(duration) && duration > 0
        ? (duration < 100 ? "<0.1s" : `${(duration / 1000).toFixed(1)}s`) : "",
      displayCommand(str(body.command ?? item.command)).startsWith("rg ") && output ? bt("b.app.runTimeline.6", { length: output.trim().split("\n").length }) : "",
    ]
      .filter(Boolean)
      .join(" · ");
    return [
      {
        ...base,
        state: code != null && code !== 0 ? "failed" : state,
        kind: "command",
        text: displayCommand(str(body.command ?? item.command)) || bt("b.app.runTimeline.7"),
        summary,
        detail: output,
      },
    ];
  }
  if (type === "fileChange") {
    const changes = Array.isArray(item.changes) ? item.changes : Array.isArray(p.changes) ? p.changes : [];
    return changes.length
      ? changes.map((c: any, n: number) => {
          const diff = str(c.diff),
            lines = diff.split("\n");
          return {
            ...base,
            id: `${key}:${n}`,
            kind: "file",
            text: str(c.path) || bt("b.app.runTimeline.8"),
            detail: diff,
            summary: `+${lines.filter((l) => l.startsWith("+") && !l.startsWith("+++")).length} −${lines.filter((l) => l.startsWith("-") && !l.startsWith("---")).length}`,
          };
        })
      : [
          {
            ...base,
            kind: "file",
            text: bt("b.app.runTimeline.8"),
            detail: str(body.text),
            summary: state === "running" ? bt("b.app.runTimeline.1") : bt("b.app.runTimeline.5"),
          },
        ];
  }
  return blocks.flatMap((block: any, index: number): AppRunEntry[] => {
    if (block.type === "text" && (body.type === "assistant" || p.type === "assistant" || raw.type === "assistant"))
      return [{ ...base, id: `${key}:${index}`, kind: "agent", text: displayAgentText(str(block.text)) }];
    if (block.type === "tool_use") {
      const input = obj(block.input);
      const file = /Read|Write|Edit/.test(str(block.name));
      const before = str(input.old_string),
        after = str(input.new_string ?? input.content);
      return [
        {
          ...base,
          id: str(block.id) || `${key}:${index}`,
          kind: file ? "file" : "command",
          state: "running",
          text: file ? str(input.file_path) || str(block.name) : displayCommand(str(input.command)) || str(block.name),
          summary: bt("b.app.runTimeline.1"),
          detail: file ? `${before ? "-" + before : ""}\n${after ? "+" + after : ""}` : JSON.stringify(input),
        },
      ];
    }
    if (block.type === "tool_result")
      return [
        {
          ...base,
          id: str(block.tool_use_id) || `${key}:${index}`,
          kind: "command",
          text: "",
          state: block.is_error ? "failed" : "completed",
          summary: block.is_error ? bt("b.app.runTimeline.4") : bt("b.app.runTimeline.5"),
          detail: typeof block.content === "string" ? block.content : JSON.stringify(block.content ?? ""),
        },
      ];
    return [];
  });
}
export function mergeRunEntries(entries: AppRunEntry[]): AppRunEntry[] {
  const map = new Map<string, AppRunEntry>();
  for (const original of entries) {
    const entry = original.kind === "agent" ? { ...original, text: displayAgentText(original.text) } : original;
    if (entry.kind === "agent" && !entry.text) continue;
    const before = map.get(entry.id);
    map.set(entry.id, {
      ...before,
      ...entry,
      text: entry.text || before?.text || bt("b.app.runTimeline.9"),
      kind: before?.kind ?? entry.kind,
      ...(before?.kind === "file" && !entry.text
        ? { detail: before.detail, summary: before.detail ? diffSummary(before.detail) : entry.summary }
        : {}),
    });
  }
  return [...map.values()].sort((a, b) => a.at.localeCompare(b.at) || a.id.localeCompare(b.id));
}

function diffSummary(diff: string): string {
  const lines = diff.split("\n");
  return `+${lines.filter((l) => l.startsWith("+") && !l.startsWith("+++")).length} −${lines.filter((l) => l.startsWith("-") && !l.startsWith("---")).length}`;
}
