import { expect, test } from "bun:test";
import { runInNewContext } from "node:vm";
import type { BoardIssue } from "../packages/issues/issues.ts";
import { zh } from "./i18n.ts";

class Element {
  children: (Element | string)[] = [];
  dataset: Record<string, string> = {};
  hidden = false;
  setAttribute() {}
  removeAttribute() {}
  append(...kids: (Element | string)[]) { this.children.push(...kids); }
  replaceChildren(...kids: Element[]) { this.children = kids; }
  set textContent(text: string) { this.children = [text]; }
  get textContent(): string { return this.hidden ? "" : this.children.map(one => typeof one === "string" ? one : one.textContent).join(""); }
}

async function browser<T>(entry: string) {
  const mod = { exports: {} as T };
  const built = await Bun.build({ entrypoints: [import.meta.dir + "/" + entry], target: "browser", format: "cjs" });
  runInNewContext(await built.outputs[0].text(), {
    module: mod, exports: mod.exports, navigator: { language: "zh" }, queueMicrotask, setInterval() {},
    document: { createElement: () => new Element(), createElementNS: () => new Element() },
  });
  return mod.exports;
}

test("原卡的技术通过、待复核和返工状态可区分，不把已通过的任务引向再次派工", async () => {
  const { can, issueView } = await browser<typeof import("./issueView.ts")>("issueView.ts");
  const issue: BoardIssue = { id: 46, at: Date.now(), ref: "Issue #46", title: "检查恢复", status: "needs_user", machine: "本机",
    project: "xuanwu", note: "", by: "Codex", after: [], job: "J120", running: false, agent: null, speed: null, then: null };
  const draw = (one: BoardIssue, full = true) => {
    const args = { detail: { issue: one, result: "核对完毕", history: [], body: "检查恢复",
      runs: [{ job: "J121", at: 1, state: "done", role: "review" }] },
      runs: new Element(), missed: false } as unknown as Parameters<typeof issueView>[1];
    return issueView(one, args, full).map(node => node.textContent).join("");
  };
  expect(draw(issue)).toContain(zh.rerun);
  const accepted = { ...issue, reviewState: "accepted" as const };
  for (const full of [true, false]) {
    const screen = draw(accepted, full);
    expect(screen).toContain("已验收");
    expect(screen).toContain("待放行");
    expect(screen).toContain("确认放行");
    expect(screen).not.toContain(zh.rerun);
    expect(screen).toContain("核对完毕");
    expect(screen).toContain("独立评审 J121");
  }
  expect(can(accepted, "queued")).toBe(false);
  expect(can(accepted, "done")).toBe(true);
  for (const reviewState of ["reviewing", "repairing"] as const) {
    const one = { ...issue, reviewState };
    expect(draw(one)).toContain(reviewState === "reviewing" ? "复核中" : "返工中");
    expect(can(one, "queued")).toBe(false);
    expect(can(one, "done")).toBe(false);
  }
  expect(draw({ ...issue, reviewState: "held" })).toContain("复核暂缓");
});

test("执行过程标明作者与独立评审，保留之前失败的真实记录", async () => {
  const { runsPanel } = await browser<typeof import("./runs.ts")>("runs.ts");
  const panel = runsPanel(async () => ({ steps: [], cut: 0 }));
  const screen = panel.show(46, [
    { job: "J120", role: "author", at: 1, state: "failed" },
    { job: "J121", role: "review", at: 2, state: "done" },
  ])!.textContent!;
  expect(screen).toMatch(/J121.*独立评审.*做完了.*J120.*作者.*当时未通过/);
});

test("窄屏任务详情的看板列保持隐藏，结果和放行动作不被挤到屏幕下半部", async () => {
  const css = await Bun.file(import.meta.dir + "/projectSettings.css").text();
  // 和 shell.css 中 > [hidden] 优先级相同，后加载的移动布局不能覆盖隐藏属性。
  expect(css).not.toMatch(/\.lab-board\s*>\s*\.lab-columns\s*\{[^}]*display:\s*flex/);
  expect(css).toMatch(/\.lab-columns:not\(\[hidden\]\)\s*\{[^}]*display:\s*flex/);
});
