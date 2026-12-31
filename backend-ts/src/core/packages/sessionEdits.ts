import { resolve } from "node:path";
import { unwrapObservedCommand } from "../../domain/acceptance/observedCommand.ts";
import { inside } from "../skills.ts";
import type { Session } from "./sessions.ts";

type Row = Record<string, any>;
export type EditWindow = { at: number; readOnly: boolean };
// 会话仍在线时，只给最近一次写入留保护时间。续聊、等待工具和轮询不能刷新它。
export const EDIT_WINDOW = 90_000;

function inProject(root: string, path: unknown) {
  return typeof path !== "string" || !path || inside(root, resolve(root, path));
}

function changingCommand(command: unknown): boolean {
  const source = Array.isArray(command)
    ? (/^-\w*c$/.test(String(command[1])) ? command[2] : command.join(" ")) : command;
  if (typeof source !== "string") return false;
  const shell = unwrapObservedCommand(source);
  // Python / Node 内联脚本的写入在引号内。普通命令则略过带引号的参数，
  // 避免把 rg 的搜索条件、chrome-use eval 的 JS 比较符当成写文件。
  if (/(?:^|[\s;&|])(?:\S+\/)?(?:python[\d.]*|node|bun|deno|ruby)\s+(?:-[ce]|--eval|-?\s*<<)/.test(shell)
    && /\b(?:(?:writeFile(?:Sync)?|appendFile(?:Sync)?|write_text|write_bytes|unlinkSync|renameSync)\s*\(|open\([^)]*,\s*["'][wax])/.test(shell)) return true;
  const commands = shell.replace(/'[^']*'|"(?:[^"\\]|\\.)*"/g, "arg").split(/[;&|\n]/).map(line => line.trim());
  return commands.some(line =>
    /^(?:\S+\/)?git\s+(?:(?:-[Cc]\s+\S+|--[^\s]+)\s+)*(?:add|am|apply|checkout|cherry-pick|clean|commit|merge|mv|rebase|reset|restore|revert|rm|switch|stash)(?:\s|$)/.test(line) ||
    /^(?:\S+\/)?(?:apply_patch|patch|mv|cp|touch|rm|mkdir|truncate|tee|install|ln)\s/.test(line) ||
    /^(?:sed|perl)\s+-\w*i/.test(line) ||
    /(?:^|\s)(?:prettier\b.*--write|eslint\b.*--fix|git\s+.*\bupdate-index)\b/.test(line) ||
    /(?:^|[^<>=\d])>>?\s*(?!\/dev\/|\/tmp\/|\/private\/tmp\/)[^\s>=&]/.test(line));
}

function toolEdits(root: string, name: string, args: Row): boolean {
  if (/^(Edit|MultiEdit|Write|NotebookEdit|write_to_file|replace_file_content|multi_replace_file_content)$/.test(name))
    return inProject(root, args.file_path ?? args.notebook_path ?? args.TargetFile ?? args.path);
  return /^(Bash|run_command|exec_command|shell|shell_command)$/.test(name)
    && inProject(root, args.workdir ?? args.cwd ?? args.Cwd)
    && changingCommand(args.cmd ?? args.command ?? args.CommandLine);
}

function patchEdits(root: string, changes: Row | undefined) {
  return !changes || Object.entries(changes).some(([path, change]) =>
    inProject(root, path) || !!change?.move_path && inProject(root, change.move_path));
}

function codexEdits(root: string, row: Row): boolean {
  const payload = row.payload;
  if (row.type === "event_msg" && payload) {
    const item = payload.item;
    if (["item_started", "item_completed"].includes(payload.type)) {
      if (item?.type === "FileChange") return patchEdits(root, item.changes);
      if (item?.type === "CommandExecution") return inProject(root, item.cwd) && changingCommand(item.command);
    }
    if (/^patch_apply_(?:begin|end)$/.test(payload.type)) return patchEdits(root, payload.changes);
    if (/^exec_command_(?:begin|end)$/.test(payload.type)) return inProject(root, payload.cwd) && changingCommand(payload.command);
  }
  if (row.type !== "response_item" || !["function_call", "custom_tool_call"].includes(payload?.type)) return false;
  if (payload.name === "apply_patch") {
    const paths = [...String(payload.input ?? "").matchAll(/^\*\*\* (?:Update File|Add File|Delete File|Move to): (.+)$/gm)];
    return !paths.length || paths.some(hit => inProject(root, hit[1]));
  }
  // 统一执行器的静态命令可在发起时识别。动态拼接的命令由实际 CommandExecution 更新。
  if (payload.name === "exec") {
    const source = String(payload.input ?? "");
    if (/\btools\.apply_patch\s*\(/.test(source)) return true;
    for (const hit of source.matchAll(/\btools\.exec_command\s*\(\s*\{\s*["']?cmd["']?\s*:\s*(["'\x60])((?:\\.|(?!\1)[^\\])*)\1/g)) {
      if (changingCommand(hit[2])) return true;
    }
    return false;
  }
  if (!["exec_command", "shell", "shell_command"].includes(payload.name)) return false;
  let input = payload.arguments;
  try { if (typeof input === "string") input = JSON.parse(input); } catch { return false; }
  return !!input && toolEdits(root, payload.name, input);
}

/** 只看本轮执行记录，抓取自报的写入和命令。窗口滑过大段输出时保留已见的写入时刻。 */
export function editWindow(one: Session, rows: Row[], previous?: EditWindow): EditWindow {
  let { at, readOnly } = previous ?? { at: 0, readOnly: false };
  for (const row of rows) {
    const when = Date.parse(row.timestamp ?? row.created_at);
    if (!Number.isFinite(when) || when < one.promptAt) continue;
    if (one.agent === "codex" && row.type === "turn_context") {
      readOnly = row.payload?.sandbox_policy?.type === "read-only";
      if (readOnly) at = 0;
      continue;
    }
    if (readOnly || when < at) continue;
    if (one.agent === "codex") {
      if (codexEdits(one.cwd, row)) at = when;
    } else if (one.agent === "claude" && row.type === "assistant" && !row.isMeta && !row.isSidechain) {
      const parts = row.message?.content;
      if (Array.isArray(parts) && parts.some(part => part?.type === "tool_use" && toolEdits(one.cwd, part.name, part.input ?? {}))) at = when;
    } else if (one.agent === "antigravity" && row.type === "PLANNER_RESPONSE" && row.source === "MODEL") {
      if (Array.isArray(row.tool_calls) && row.tool_calls.some((call: Row) => call && toolEdits(one.cwd, call.name, call.args ?? {}))) at = when;
    }
  }
  return { at, readOnly };
}
