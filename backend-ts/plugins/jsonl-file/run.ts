/**
 * jsonl-file 来源插件（TD-2 第 11 节）：读一个 TD-2 5.1 格式的 JSONL 文件，把事件写到 stdout。
 *
 * 环境变量（由宿主传入）：
 * - JSONL_FILE：文件路径（相对路径按插件目录解析）
 * - JSONL_REPLAY_SPEED：0 = 一次读完；> 0 时按相邻事件 occurred_at 间隔 / 倍速等待（单次上限 60 秒）
 * - XUANWU_CURSOR：上次保存的游标 `line:<已读行数>`
 *
 * 游标为已处理的物理行数；文件变短（被替换）时从头读，宿主按 id 去重。
 * 文件里的非 JSON 行写 stderr 后跳过；`type` 不是 event 的行忽略（宿主游标/状态只能由插件自己产生）。
 */
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

const CURSOR_EVERY = 100;
const MAX_WAIT_MS = 60_000;

function parseCursor(raw: string | undefined): number {
  const match = /^line:(\d+)$/.exec(raw?.trim() ?? "");
  return match ? Number(match[1]) : 0;
}

function eventTime(value: unknown): number {
  if (typeof value === "number") return value > 1e12 ? value : value * 1000;
  if (typeof value !== "string") return Number.NaN;
  if (/^\d+$/.test(value)) return eventTime(Number(value));
  return Date.parse(value);
}

function emit(value: unknown): void {
  process.stdout.write(`${JSON.stringify(value)}\n`);
}

async function main(): Promise<number> {
  const file = process.env.JSONL_FILE?.trim() ?? "";
  if (file === "") {
    process.stderr.write("jsonl-file: JSONL_FILE is not set\n");
    return 2;
  }
  const speed = Number(process.env.JSONL_REPLAY_SPEED ?? "0");
  if (!Number.isFinite(speed) || speed < 0) {
    process.stderr.write("jsonl-file: JSONL_REPLAY_SPEED must be a number >= 0\n");
    return 2;
  }
  let text: string;
  try {
    text = readFileSync(resolve(file), "utf8");
  } catch (caught) {
    process.stderr.write(`jsonl-file: cannot read file: ${caught instanceof Error ? caught.message : String(caught)}\n`);
    return 1;
  }
  const lines = text.split("\n");
  if (lines.at(-1) === "") lines.pop();
  let start = parseCursor(process.env.XUANWU_CURSOR);
  if (start > lines.length) {
    process.stderr.write(`jsonl-file: cursor line:${start} is beyond end of file (${lines.length} lines); restarting from the top\n`);
    start = 0;
  }

  let previousAt = Number.NaN;
  for (let index = start; index < lines.length; index += 1) {
    const raw = lines[index]!.trim();
    if (raw !== "") {
      let parsed: unknown;
      try {
        parsed = JSON.parse(raw);
      } catch {
        process.stderr.write(`jsonl-file: skipped line ${index + 1}: not valid JSON\n`);
        parsed = undefined;
      }
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
        const event = parsed as Record<string, unknown>;
        if (event.type === undefined || event.type === "event") {
          const at = eventTime(event.occurred_at);
          if (speed > 0 && Number.isFinite(previousAt) && Number.isFinite(at) && at > previousAt) {
            await Bun.sleep(Math.min((at - previousAt) / speed, MAX_WAIT_MS));
          }
          if (Number.isFinite(at)) previousAt = at;
          emit({ ...event, type: "event" });
        }
      }
    }
    if ((index + 1) % CURSOR_EVERY === 0) emit({ type: "cursor", cursor: `line:${index + 1}` });
  }
  if (lines.length > start || start === 0) emit({ type: "cursor", cursor: `line:${lines.length}` });
  return 0;
}

process.exitCode = await main();
