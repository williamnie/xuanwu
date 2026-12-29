import { expect, test } from "bun:test";
import { Database } from "bun:sqlite";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { dayKey } from "../../clock.ts";
import { chatBench, ME } from "../chatBench.ts";
import { dailyPackage } from "./daily.ts";

test("日报那天带着回话对照，看日报的工具也查得到；没有就不提", async () => {
  const dir = mkdtempSync(join(tmpdir(), "xuanwu-drafts-")), c = await chatBench();
  const pack = dailyPackage({ dir, now: () => c.b.clock.now(), core: () => c.core, brain: undefined as never, sites: () => [], projects: () => undefined });
  try {
    await c.card("十点整，三楼会议室");
    c.direct({ id: "m1", text: "十点，三楼", from: ME, name: "小北" });
    await c.heard("十点，三楼");
    const day = dayKey(c.b.clock.now()), other = dayKey(c.b.clock.now() - 86_400_000);
    const db = new Database(join(dir, "daily.db"));
    for (const one of [day, other]) db.run("insert into entries values (?,'x','x','网站','玄武 · 导出好了')", [one]);
    db.close();
    expect(pack.page.show(day).drafts).toMatchObject([{ who: "张三", draft: "十点整，三楼会议室", real: "十点，三楼" }]);
    expect(pack.page.show(other).drafts).toEqual([]);
    const look = async (from: string) => (await pack.actions[0].run({ from }, "")).text;
    expect(await look(day)).toContain("玄武写的：十点整，三楼会议室\n  主人发的：十点，三楼");
    expect(await look(other)).not.toContain("对照");
  } finally { pack.close(); await c.close(); rmSync(dir, { recursive: true, force: true }); }
});
