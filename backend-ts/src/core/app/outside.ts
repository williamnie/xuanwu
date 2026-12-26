import { chmodSync, mkdirSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { Core } from "../core.ts";
import { Refused } from "../turn.ts";

/** 主人的 Codex、Claude 从命令行找插件说话的地址，后面跟插件的编号。 */
export const OUTSIDE = "/api/outside/";
/** 一批 issue 可能很长。 */
const MOST = 2_000_000;
const refusal = (status: number, message: string) => Response.json({ message }, { status });

/** 把窄凭据放在主人的主目录里，技能里的脚本从这里拿。它只能提，不能开始，所以给 AI 看到也不要紧。 */
export function keepKey(home: string, hub: string, token: string): void {
  const file = join(home, ".xuanwu/issues.json");
  mkdirSync(join(home, ".xuanwu"), { recursive: true });
  writeFileSync(`${file}.new`, JSON.stringify({ hub, token }), { mode: 0o600 });
  chmodSync(`${file}.new`, 0o600);
  renameSync(`${file}.new`, file);
}

/** 凭据由门核对过才到这里。from 是哪台电脑。 */
export async function fromOutside(core: Core, request: Request, path: string, from: string): Promise<Response> {
  if (request.method !== "POST") return refusal(404, "没有这个地址");
  if (!(Number(request.headers.get("content-length") ?? Infinity) <= MOST)) {
    await request.body?.pipeTo(new WritableStream()); // 不读完就回，对面下一个请求会卡住
    return refusal(413, "太长了，分几批建");
  }
  const pack = core.packages.find(one => one.outside && one.id === path.slice(OUTSIDE.length));
  if (!pack) return refusal(404, "玄武那边没有开这个插件");
  try {
    const body: unknown = await request.json();
    if (!body || typeof body !== "object" || Array.isArray(body)) throw new Refused("内容没写对");
    return Response.json(await pack.outside!(body as Record<string, unknown>, from) ?? {});
  } catch (error) {
    if (error instanceof Refused) return refusal(409, error.message);
    if (error instanceof SyntaxError) return refusal(400, "内容不是 JSON");
    console.error("[core] 外面的请求出错", error);
    return refusal(500, "出错了，看一下玄武那边的日志");
  }
}
