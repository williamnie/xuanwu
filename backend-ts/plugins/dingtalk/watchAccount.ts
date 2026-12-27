const part = /^[a-zA-Z0-9_][a-zA-Z0-9_.-]{0,127}$/;
export const watchProfile = /^[a-zA-Z0-9_][a-zA-Z0-9_.-]{0,127}:[a-zA-Z0-9_][a-zA-Z0-9_.-]{0,127}$/;

/** 只认 dws 只读登录状态已经核实的组织和用户。 */
export function identityOfStatus(stdout: string): string | undefined {
  try {
    const row = JSON.parse(stdout) as { authenticated?: boolean; reason?: string; corp_id?: string; user_id?: string };
    if (row.authenticated === true && !row.reason && typeof row.corp_id === "string" && typeof row.user_id === "string"
      && part.test(row.corp_id) && part.test(row.user_id)) return `${row.corp_id}:${row.user_id}`;
  } catch { /* 老版本没有这份已核实的身份。 */ }
  return undefined;
}

export async function currentWatchAccount() {
  const proc = Bun.spawn(["dws", "auth", "status", "--readonly", "--format", "json"], { stdin: "ignore", stdout: "pipe", stderr: "ignore" });
  const [stdout, code] = await Promise.all([new Response(proc.stdout).text(), proc.exited]);
  return code === 0 ? identityOfStatus(stdout) : undefined;
}
