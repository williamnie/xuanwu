import { afterEach, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { ExecutorProvider } from "../../providers/types.ts";
import { type Bench, bench } from "../exam/bench.ts";
import type { Package } from "../package.ts";
import { type Coder, codePackage } from "./code.ts";
import { coderOf } from "./coders.ts";
import { type Board, issuesPackage } from "./issues/issues.ts";
import { Projects } from "./projects/book.ts";
import { projectsPackage } from "./projects/projects.ts";
import { buildTools } from "../tools.ts";

/** Codex 的 fast：更快，也更费额度。项目能定，一个 issue、一次派活也能单独定；别家没有。 */
let now: Bench | undefined, dir = "";
afterEach(() => { now?.dispose(); now = undefined; rmSync(dir, { recursive: true, force: true }); });

async function open() {
  dir = mkdtempSync(join(tmpdir(), "xuanwu-speed-"));
  mkdirSync(join(dir, "甲"));
  const seen: Array<[agent: string, speed: string | undefined]> = [];
  const coder = (id: string, name: string): Coder => ({ id, name, run({ speed, step }) { seen.push([id, speed]); step({ thread: `${id}-1`, said: "好了" }); return { done: Promise.resolve(), stop: () => Promise.resolve(true) }; } });
  let book!: Projects;
  const mine = now = await bench(clock => {
    book = new Projects(join(dir, "p"), { now: () => clock.now(), here: "本机", reserved: () => [] });
    const agents = () => [{ id: "codex", name: "Codex" }, { id: "claude", name: "Claude" }];
    const packages: Package[] = [codePackage({ dir: join(dir, "code"), home: dir, rules: () => ({}), coders: () => [coder("codex", "Codex"), coder("claude", "Claude")] }),
      projectsPackage({ book, now: () => clock.now(), machines: () => [{ name: "本机", online: true }], agents, most: () => 2, setMost: () => undefined }),
      issuesPackage({ dir: join(dir, "i"), now: () => clock.now(), home: () => dir, own: () => undefined, projects: () => book })];
    return { packages };
  });
  book.report("本机", dir, [{ path: join(dir, "甲"), remote: null, usedAt: 1 }], []);
  const pack = (id: string) => mine.core.packages.find(one => one.id === id)!;
  const use = async (name: string, args: object) => ((await buildTools(mine.core).find(tool => tool.name === name)!.execute("", args as never, undefined, undefined, undefined as never)).content[0] as { text: string }).text;
  const start = async (args: Record<string, unknown>) => {
    mine.core.gate.request("job_code", { project: "~/甲", task: "改", ...args }, await mine.turn("owner", "办这件"));
    await mine.settle();
    return String(mine.core.store.get("select text from journal where kind='receipt' order by id desc limit 1")?.text ?? "");
  };
  return { mine, seen, book, pack, use, start };
}

test("派活时说了用 fast 就用；接着做的不用再说；说回标准就标准；没说的听 Codex 自己的", async () => {
  const lab = await open();
  await lab.start({});
  await lab.start({ speed: "fast" });
  await lab.start({ continue: "J2", task: "补" });
  await lab.start({ continue: "J3", task: "再补", speed: "standard" });
  expect(lab.seen).toEqual([["codex", undefined], ["codex", "fast"], ["codex", "fast"], ["codex", "standard"]]);
  expect(lab.mine.core.actions.get("job_code")!.preview({ project: "~/甲", task: "改", agent: "codex", speed: "fast" })).toContain("fast");
});

test("别家没有 fast，点名要就当场说，不悄悄当没听见", async () => {
  const lab = await open();
  await lab.start({ agent: "claude", speed: "fast" });
  expect(lab.seen).toEqual([]);
  expect(JSON.stringify(lab.mine.core.store.all("select text from journal"))).toContain("只有 Codex 有 fast");
});

test("项目定了 fast：跟着 Codex 走，换了 AI 就清掉；页面和眼前情况都看得到", async () => {
  const lab = await open();
  await lab.mine.turn("owner", "办这件");
  expect(await lab.use("set_project", { project: "甲", speed: "fast" })).toContain("先定用谁");
  expect(await lab.use("set_project", { project: "甲", agent: "claude", speed: "fast" })).toContain("只有 Codex");
  await lab.use("set_project", { project: "甲", agent: "codex", speed: "fast" });
  expect(lab.book.how("本机", "~/甲")).toMatchObject({ agent: "codex", speed: "fast" });
  expect((lab.pack("projects").page!.view() as { projects: unknown[] }).projects[0]).toMatchObject({ speed: "fast" });
  expect(lab.pack("projects").now!().rows.join()).toContain("codex fast");
  expect(await lab.use("set_project", { project: "甲", speed: "超快" })).toContain("fast 或 standard");
  await lab.use("set_project", { project: "甲", agent: "claude" });
  expect(lab.book.find("甲")).toMatchObject({ agent: "claude", speed: null });
});

test("一个 issue 单独要快：玄武记在单子上，派活时带过去，看板看得到；外面的 AI 自己定不了", async () => {
  const lab = await open();
  const one = { title: "修好", project: "甲", body: "改对\n验收标准：测试过" };
  await lab.mine.turn("owner", "办这件");
  await lab.use("save_issue", { ...one, speed: "fast" });
  await lab.use("save_issue", { ...one, title: "慢慢来" });
  const board = () => (lab.pack("issues").page!.view() as Board).issues;
  expect(board().map(row => row.speed)).toEqual(["fast", null]);
  expect(await lab.use("look_issues", { issue: "Issue #1" })).toContain("fast");
  await lab.use("save_issue", { id: "Issue #2", speed: "fast" });
  await lab.use("save_issue", { id: "Issue #2", speed: "none" });
  expect(board()[1].speed).toBeNull();
  await lab.pack("issues").page!.press({ act: "move", issues: [1], to: "queued" });
  await lab.mine.settle();
  expect(lab.seen).toEqual([["codex", "fast"]]);
  expect(() => lab.pack("issues").outside!({ act: "create", by: "Codex", issues: [{ ...one, title: "自己加急", speed: "fast" }] }, "本机")).toThrow("不认识 speed");
});

test("传给 Codex 的是它认的档名，别家不传", async () => {
  const asked: Array<[string, string | undefined]> = [];
  const provider = (id: string) => ({ id, capabilities: [], run: (input: { serviceTier?: string; onEvent?(event: object): void }) => {
    asked.push([id, input.serviceTier]);
    setTimeout(() => input.onEvent?.({ type: "done", status: "completed", runEvent: { terminal: true, outcome: "succeeded" } }), 1);
    return Promise.resolve({ runId: "r", session: { provider: id, sessionId: "s", turnId: "t" } });
  } }) as unknown as ExecutorProvider;
  const go = (id: string, speed?: "fast" | "standard") => coderOf(provider(id), () => ({})).run({ job: "J1", cwd: "/tmp", mode: "change", prompt: "改", whole: "改", speed, step: () => undefined }).done;
  await go("codex", "fast"); await go("codex", "standard"); await go("codex"); await go("claude", "fast");
  expect(asked).toEqual([["codex", "priority"], ["codex", "default"], ["codex", undefined], ["claude", undefined]]);
});
