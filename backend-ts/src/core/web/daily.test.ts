import { expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fauxAssistantMessage } from "@earendil-works/pi-ai";
import { dayKey } from "../clock.ts";
import { fauxBrain } from "../exam/faux.ts";
import { startLab } from "./server.ts";

test("网页按天拿日报，拔掉时页面和查日报工具一起消失，接回来还在", async () => {
  const dir = mkdtempSync(join(tmpdir(), "xuanwu-daily-web-"));
  const main = await fauxBrain(), helper = await fauxBrain([fauxAssistantMessage('[{"title":"网站报表已导出","lead":"","ids":[0]},{"kind":"progress","ids":[0],"label":"网站","text":"报表已导出"}]')], "daily-helper");
  const lab = await startLab({ dir, home: dir, port: 0, brain: main.brain, sorter: helper.brain,
    sites: () => [{ name: "本机", ask: async ask => ask.do === "daily" ? [{ start: ask.bounds[0], cwd: "~/网站", id: "demo", agent: "codex", request: "导出报表", result: "报表已导出" }] : [] }] });
  try {
    const toggle = (on: boolean) => fetch(lab.url + "/api/plug", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ id: "diary", on }) });
    const day = new Date(lab.core.clock.now());
    day.setDate(day.getDate() - 7);
    const page = async () => (await fetch(lab.url + "/api/page?id=diary&item=" + dayKey(+day))).json();
    for (let i = 0; i < 100 && !JSON.stringify(await page()).includes("报表已导出"); i++) await Bun.sleep(10);
    const before = await page();
    expect(JSON.stringify(before)).toContain("报表已导出");
    expect(before).toMatchObject({ report: { title: "网站报表已导出", pending: [], routine: [] } });
    expect(lab.core.actions.has("look_daily")).toBe(true);
    expect((await toggle(false)).ok).toBe(true);
    expect(await page()).toEqual({});
    expect(lab.core.actions.has("look_daily")).toBe(false);
    expect((await toggle(true)).ok).toBe(true);
    expect(await page()).toEqual(before);
    expect(helper.left()).toBe(0);
  } finally { await lab.stop(); rmSync(dir, { recursive: true, force: true }); }
});

test("日报按完整项目名取当天条目，保留验收说明，不带其他项目或跨项目摘要", async () => {
  const { diaryEntries } = await import("./daily.ts");
  const groups = [
    { project: "网页", lines: ["Issue #20 · 导出已修复 — 还没有上线", "Codex：下载测试通过"] },
    { project: "网页端", lines: ["Issue #2 · 另一个项目"] },
    { project: "~/其他/网页", lines: ["同名目录"] },
  ];
  expect(diaryEntries(groups, "网页")).toEqual([
    { issue: 20, text: "导出已修复 — 还没有上线" }, { text: "Codex：下载测试通过" },
  ]);
  expect(diaryEntries(groups, "没有的")).toEqual([]);
});
