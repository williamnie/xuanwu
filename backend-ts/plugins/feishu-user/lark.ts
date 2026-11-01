/** 跑 lark-cli：参数不经 shell，可选 stdin；凭据全由 lark-cli 自己保管，插件不碰。 */
import { LARK, LARK_ENV } from "./map.ts";

export type LarkResult = { code: number; signaled: boolean; stdout: string; stderr: string };

export async function lark(args: string[], stdin?: string): Promise<LarkResult> {
  const proc = Bun.spawn([LARK, ...args], {
    stdin: stdin === undefined ? "ignore" : "pipe", stdout: "pipe", stderr: "pipe", env: { ...process.env, ...LARK_ENV }
  });
  if (stdin !== undefined && proc.stdin) {
    proc.stdin.write(stdin);
    proc.stdin.end();
  }
  const [stdout, stderr, code] = await Promise.all([new Response(proc.stdout).text(), new Response(proc.stderr).text(), proc.exited]);
  return { code, signaled: proc.signalCode !== null, stdout, stderr };
}
