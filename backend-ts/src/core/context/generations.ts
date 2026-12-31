import { closeSync, existsSync, fsyncSync, mkdirSync, openSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { basename, join } from "node:path";
import type { Trim } from "./projection.ts";

export interface Generation {
  gen: number;
  /** 这一代用哪份会话。文件可能还没写出来，写没写成都以这里的编号为准。 */
  session: string; file: string;
  trim: Trim;
  /** 整理时的库是什么样，撤了权、忘了东西就对不上。 */
  stamp: string;
}
const POINTER = "active.json";
const sumOf = (text: string) => new Bun.CryptoHasher("sha256").update(text).digest("hex");
const named = (gen: number) => `gen-${gen}.json`;

/** 先写全再改名，断电只会留下旧的或者新的。 */
function save(path: string, text: string): void {
  const fd = openSync(`${path}.tmp`, "w", 0o600);
  try { writeFileSync(fd, text); fsyncSync(fd); } finally { closeSync(fd); }
  renameSync(`${path}.tmp`, path);
}

/**
 * 现在用的是哪一代：一个小文件指着一份带校验的快照。不再按修改时间猜哪份会话最新。
 * 快照写好、指针没换的不算数；换了指针的，重启后一定用它。
 */
export class Generations {
  constructor(private readonly dir: string) {}

  /** 有没有立过指针。没立过的是老版本留下的，坏了的算立过。 */
  get known(): boolean { return existsSync(join(this.dir, POINTER)); }

  read(): Generation | undefined {
    try {
      const { gen, sum } = JSON.parse(readFileSync(join(this.dir, POINTER), "utf8")) as { gen: number; sum: string };
      const text = readFileSync(join(this.dir, named(gen)), "utf8");
      if (sumOf(text) !== sum) return undefined;
      const found = JSON.parse(text) as Generation;
      return found.gen === gen && found.file === basename(found.file) && Array.isArray(found.trim?.gone) && !!found.trim.clips ? found : undefined;
    } catch { return undefined; }
  }

  /** 换成下一代。before 对不上说明别处已经换过了，这份作废。 */
  commit(before: number, next: Omit<Generation, "gen">, alone = false): Generation | undefined {
    if (this.known && (this.read()?.gen ?? before) !== before) return undefined;
    const made: Generation = { ...next, gen: before + 1 }, text = JSON.stringify(made), path = join(this.dir, named(made.gen));
    mkdirSync(this.dir, { recursive: true, mode: 0o700 });
    save(path, text);
    if (readFileSync(path, "utf8") !== text) return undefined;
    save(join(this.dir, POINTER), JSON.stringify({ gen: made.gen, sum: sumOf(text) }));
    // 上一代留着好核对，更早的和没用上的清掉。因为忘掉东西换的代，上一代里还写着，也不留。
    for (const file of readdirSync(this.dir)) {
      const gen = /^gen-(\d+)\.json(?:\.tmp)?$/.exec(file)?.[1];
      if (gen && Number(gen) !== made.gen && (alone || Number(gen) !== before)) rmSync(join(this.dir, file), { force: true });
    }
    return made;
  }
}

/** 会话文件认得出、每一行都完整才接着用。最后一行可能只写了一半，Pi 自己会跳过。 */
export function intact(path: string, session: string): boolean {
  try {
    const lines = readFileSync(path, "utf8").split("\n").filter(Boolean);
    const head = JSON.parse(lines[0]) as { type?: string; id?: string };
    if (head.type !== "session" || head.id !== session) return false;
    for (const line of lines.slice(1, -1)) JSON.parse(line);
    return true;
  } catch { return false; }
}
