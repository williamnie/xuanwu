import { mkdirSync, readFileSync, readdirSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import type { SessionCreateInput } from "../types.ts";

/** 重启后接回所需的最小事实；不保存提示词、回复或 hook 凭据。 */
export type HerdrTerminalRecord = {
  id: string;
  pane: string;
  cwd: string;
  model: string;
  policy: NonNullable<SessionCreateInput["policy"]>;
  startedAt: string;
  /** 续聊进用户自己会话的终端：保留原生权限模式。 */
  native?: boolean;
};

const SESSION_ID = /^[0-9a-f-]{36}$/i;

/**
 * herdr 终端台账：服务（中心或节点）重启后据此核实 pane 归属并重新挂上 hooks。
 * 文件仅当前用户可读写，写入采用 rename 保证原子性；损坏或不认识的记录直接丢弃。
 */
export class HerdrTerminalStore {
  readonly root: string;
  private readonly file: string;

  constructor(stateDir: string) {
    // Claude 在任务 cwd 中启动，--settings 必须是绝对路径；stateDir 默认相对服务进程 cwd。
    this.root = resolve(stateDir, "claude-herdr");
    this.file = join(this.root, "terminals.json");
    mkdirSync(join(this.root, "hooks"), { recursive: true, mode: 0o700 });
  }

  hooksDir(id: string): string {
    if (!SESSION_ID.test(id)) throw new Error("Invalid Claude session ID");
    return join(this.root, "hooks", id);
  }

  list(): HerdrTerminalRecord[] {
    try {
      const parsed = JSON.parse(readFileSync(this.file, "utf8"));
      return Array.isArray(parsed) ? parsed.filter(isRecord) : [];
    } catch { return []; }
  }

  put(record: HerdrTerminalRecord): void {
    this.write([...this.list().filter((item) => item.id !== record.id), record]);
  }

  remove(id: string): void {
    const records = this.list();
    if (records.some((item) => item.id === id)) this.write(records.filter((item) => item.id !== id));
  }

  /**
   * 台账之外的 hooks 目录属于已收口或不可核实的会话，删除后对应终端的工具调用会被拒绝。
   * 保留但尚未接回（armed 之外）的目录去掉上次进程留下的 curl.conf，避免旧端口被他人占用后收到审批请求。
   */
  pruneHooks(keep: Set<string>, armed: Set<string> = new Set()): void {
    for (const name of safeReaddir(join(this.root, "hooks"))) {
      if (!keep.has(name)) rmSync(join(this.root, "hooks", name), { recursive: true, force: true });
      else if (!armed.has(name)) rmSync(join(this.root, "hooks", name, "curl.conf"), { force: true });
    }
  }

  private write(records: HerdrTerminalRecord[]): void {
    const pending = `${this.file}.${process.pid}.tmp`;
    writeFileSync(pending, JSON.stringify(records), { mode: 0o600 });
    renameSync(pending, this.file);
  }
}

function safeReaddir(path: string): string[] {
  try { return readdirSync(path); } catch { return []; }
}

function isRecord(value: unknown): value is HerdrTerminalRecord {
  if (!value || typeof value !== "object") return false;
  const record = value as Record<string, unknown>;
  return typeof record.id === "string" && SESSION_ID.test(record.id)
    && typeof record.pane === "string" && record.pane !== ""
    && typeof record.cwd === "string" && record.cwd !== ""
    && typeof record.model === "string"
    && typeof record.startedAt === "string"
    && !!record.policy && typeof record.policy === "object";
}
