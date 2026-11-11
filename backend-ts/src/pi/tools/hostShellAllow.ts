/**
 * host_shell 的"以后都允许"名单：用户在批准卡上点「以后都允许 <程序>」后，
 * 这个程序的单条简单命令（alwaysAllowableProgram 认可的）以后直接执行，不再问。
 * 存 app_preferences 的 pi.host_shell.allowed_programs；可经 /api/pi/host-shell/allowed-programs 查看和撤销。
 */
import type { RunnerDatabase } from "../../db/database.ts";
import { cleanString } from "../../util/values.ts";

export const HOST_SHELL_ALLOW_KEY = "pi.host_shell.allowed_programs";

export type HostShellAllowedProgram = { program: string; granted_by: string; granted_at: string; example: string };

export function listHostShellAllowedPrograms(db: RunnerDatabase): HostShellAllowedProgram[] {
  const row = db.sqlite.query<{ value: string }, [string]>("select value from app_preferences where key=?").get(HOST_SHELL_ALLOW_KEY);
  try {
    const parsed = JSON.parse(row?.value || "[]") as unknown;
    return Array.isArray(parsed) ? parsed.filter((item): item is HostShellAllowedProgram =>
      Boolean(item) && typeof item === "object" && typeof (item as HostShellAllowedProgram).program === "string") : [];
  } catch { return []; }
}

export function isHostShellProgramAllowed(db: RunnerDatabase, program: string): boolean {
  return program !== "" && listHostShellAllowedPrograms(db).some(item => item.program === program);
}

export function grantHostShellProgram(db: RunnerDatabase, input: { program: string; grantedBy: string; example: string; now?: Date }): HostShellAllowedProgram[] {
  const program = cleanString(input.program);
  if (!program) throw new Error("program is required");
  const next = [
    ...listHostShellAllowedPrograms(db).filter(item => item.program !== program),
    { program, granted_by: cleanString(input.grantedBy), granted_at: (input.now ?? new Date()).toISOString(), example: cleanString(input.example).slice(0, 200) }
  ];
  write(db, next, input.now);
  return next;
}

export function revokeHostShellProgram(db: RunnerDatabase, program: string, now?: Date): HostShellAllowedProgram[] {
  const next = listHostShellAllowedPrograms(db).filter(item => item.program !== program);
  write(db, next, now);
  return next;
}

function write(db: RunnerDatabase, items: HostShellAllowedProgram[], now = new Date()) {
  db.sqlite.run(
    "insert into app_preferences (key, value, updated_at) values (?, ?, ?) on conflict(key) do update set value=excluded.value, updated_at=excluded.updated_at",
    [HOST_SHELL_ALLOW_KEY, JSON.stringify(items), now.toISOString()]
  );
}
