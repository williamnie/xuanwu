import { afterAll, afterEach, expect, test } from "bun:test";
import { type ChildProcess, spawn } from "node:child_process";
import { realpathSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { type Bench, bench } from "../exam/bench.ts";
import { type Coder, codePackage } from "./code.ts";
import type { FileRules } from "./files.ts";

/**
 * 第 3 步第一项的考题：给 Codex、Claude 派活。主人 2026-12-24 定的：就在他的项目目录里干，用他自己的登录和设置，不拿拷贝；
 * 玄武盯着，做完了告诉他。他自己在 Codex 里干活，一点不受影响。这里干活的是一段脚本，不花钱。
 */
const root = mkdtempSync(join(tmpdir(), "xuanwu-code-"));
afterAll(() => rmSync(root, { recursive: true, force: true }));
let now: Bench | undefined;
afterEach(() => { now?.dispose(); now = undefined; for (const child of children) end(child); });

const git = (cwd: string, ...args: string[]) => {
  const run = Bun.spawnSync(["git", ...args], { cwd });
  if (run.exitCode) throw new Error(run.stderr.toString());
  return run.stdout.toString().trim();
};
let count = 0;
function owner() {
  const home = join(root, `home${++count}`);
  const project = join(home, "项目甲");
  mkdirSync(project, { recursive: true });
  git(project, "init", "-q", "-b", "main");
  git(project, "config", "user.name", "主人");
  git(project, "config", "user.email", "owner@example.test");
  writeFileSync(join(project, "add.js"), "export const add = (a, b) => a - b;\n");
  writeFileSync(join(project, "别的.js"), "export {};\n");
  git(project, "add", ".");
  git(project, "commit", "-qm", "开头");
  return { home, project };
}
/** 照脚本干活的 AI。$THREAD 是上一次那段对话，$TASK 是给它的话。真的那两个是 Codex 的 RPC 和 herdr 里的 Claude，见 coders.ts。 */
function scripted(id: "codex" | "claude", script: string): Coder {
  return { id, name: id === "codex" ? "Codex" : "Claude", run({ cwd, mode, prompt, thread, model, effort, step }) {
    const child = spawn("bash", ["-c", `say() { printf 'SAY %s\\n' "$1"; }; ${script}`], { cwd, detached: true, env: { ...process.env, THREAD: thread ?? "", MODE: mode, TASK: prompt, HOW: `${model ?? "随便"}/${effort ?? "随便"}` }, stdio: ["ignore", "pipe", "ignore"] });
    children.add(child);
    createInterface({ input: child.stdout! }).on("line", line => {
      const [, word, rest] = /^(\w+) (.*)$/.exec(line) ?? [];
      if (word === "SAY") step({ said: rest });
      if (word === "THREAD") step({ thread: rest });
      if (word === "STUCK") step({ stuck: rest });
      if (word === "RUN") step({ command: rest });
      if (word === "USED") step({ used: { input: Number(rest), cached: 0, output: 0, calls: 1 } });
      if (word === "BAD") bad = rest;
    });
    let bad = "";
    const done = new Promise<void>((yes, no) => child.on("close", code => { children.delete(child); bad || code ? no(new Error(bad || `退出码 ${code}`)) : yes(); }));
    return { done, async stop() { end(child); await done.catch(() => undefined); } };
  } };
}
const children = new Set<ChildProcess>();
const end = (child: ChildProcess) => { try { process.kill(-child.pid!, "SIGKILL"); } catch { /* 已经退了 */ } };
const FIX = "sed -i.bak 's/a - b/a + b/' add.js; rm add.js.bak; say 改好了";

async function open(scripts: { codex?: string; claude?: string }, at = owner(), rules: () => FileRules = () => ({}), most?: () => number) {
  const dir = join(at.home, ".xuanwu/core/code");
  const used: number[] = [];
  const pack = codePackage({ dir, home: at.home, rules, most, onUsage: one => { used.push(one.input); },
    coders: () => (["codex", "claude"] as const).filter(id => scripts[id] !== undefined).map(id => scripted(id, scripts[id]!)) });
  const mine = now = await bench({ packages: [pack] });
  const row = (id: number) => mine.core.jobs.row(id) as unknown as { state: string; result: string; progress: string } | undefined;
  const until = async (good: () => unknown, seconds = 10) => { for (const end = Date.now() + seconds * 1000; !good();) { if (Date.now() > end) throw new Error(`等不到：${good} ${JSON.stringify(mine.core.store.all("select * from jobs"))}`); await Bun.sleep(20); } };
  const done = async (id: number) => { await until(() => row(id) && row(id)!.state !== "running"); return row(id)!; };
  const act = async (args: Record<string, unknown>, from: "owner" | "other" | "follow" = "owner") => {
    const turn = await mine.turn(from === "follow" ? "result" : from, "办这件", { followsUp: from === "follow" });
    mine.core.gate.request("job_code", { project: "~/项目甲", task: "加法写反了，改对", ...args }, turn, {});
    await Promise.all(mine.core.gate.inflight);
    const grant = mine.core.store.get("select * from grants order by id desc limit 1")!;
    const receipt = mine.core.store.get("select status, text from journal where kind='receipt' and action=? order by id desc", grant.id);
    return { state: grant.state as string, ok: receipt?.status === "done", text: String(receipt?.text ?? "") };
  };
  const look = async (args: Record<string, unknown>) => (await mine.core.actions.get("look_code")!.run(args, "", undefined, mine.core.journal.log({}))).text;
  return { ...at, dir, act, done, row, until, look, used, bench: mine };
}
const running = (what: string) => Bun.spawnSync(["pgrep", "-f", `^${what}`]).stdout.toString().trim();

test("主人说改就开工，就在他的目录里改，不拿拷贝；做完像一封信那样回来，写明动了哪些文件", async () => {
  const lab = await open({ codex: `pwd > "$HOME/在哪"; echo USED 1200; ${FIX}`.replace("$HOME/在哪", join(root, "在哪")) });
  expect((await lab.act({})).ok).toBe(true);
  const job = await lab.done(1);
  expect(job.state).toBe("done");
  for (const part of ["改好了", "add.js", "没提交"]) expect(job.result).toContain(part);
  expect(job.result).not.toContain("别的.js");
  expect(readFileSync(join(root, "在哪"), "utf8").trim()).toBe(realpathSync(lab.project));
  expect(readFileSync(join(lab.project, "add.js"), "utf8")).toContain("a + b");
  expect(lab.used).toEqual([1200]);
  expect(git(lab.project, "branch", "--format=%(refname:short)")).toBe("main");
  expect(await lab.look({ job: "J1" })).toContain("+export const add = (a, b) => a + b;");
  const letter = lab.bench.core.store.get("select who, follows_up, note from inbox where who='result' and channel='code'")!;
  expect([letter.who, letter.follows_up, String(letter.note).includes("不是主人说的话")]).toEqual(["result", 1, true]);
});

test("改代码默认在当前分支提交，交代单明确不提交时新对话和续聊都照办", async () => {
  const lab = await open({ codex: `echo THREAD t-1; say "$(echo "$TASK" | tr '\\n' ' ')"` });
  await lab.act({});
  const first = (await lab.done(1)).result;
  expect(first).toContain("加法写反了，改对");
  for (const rule of ["当前分支", "只提交本次改动", "保留他人改动", "提交：", "没提交：", "不推送", "不部署"]) expect(first).toContain(rule);
  for (const [i, args] of [{ task: "改完别提交" }, { task: "补测试，先不要提交", continue: "J2" }].entries()) {
    await lab.act(args);
    const sent = (await lab.done(i + 2)).result;
    expect(sent).toContain("这次不要提交");
    expect(sent).not.toContain("只提交本次改动");
  }
  await lab.act({ task: "修正“别提交”的提示语。分不开的文件留着不提交，其他照常。", continue: "J3" });
  expect((await lab.done(4)).result).toContain("只提交本次改动");
});

test("正文以绝对路径或环境标记开头时保留原文，避免被当作指令或系统注入", async () => {
  const lab = await open({ codex: 'say "$(echo "$TASK" | tr \'\\n\' \' \')"' });
  for (const [i, task] of ["/blog 的推荐顺序不对", "# AGENTS.md 里的项目规则需要更新"].entries()) {
    await lab.act({ task });
    expect((await lab.done(i + 1)).result).toContain("任务：" + task);
  }
});

test("看改了什么，只看它自己报的那个提交；主人同时提交的、没提交的都不混进来", async () => {
  const lab = await open({ codex: `${FIX}; git commit -qam 修加法; ID=$(git rev-parse --short HEAD); echo "// 主人的" >> 别的.js; git commit -qam 主人自己的; echo 主人的草稿 > 草稿.txt; say "提交：$ID"` });
  await lab.act({});
  await lab.done(1);
  const seen = await lab.look({ job: "J1" });
  expect(seen).toContain("a + b");
  expect(seen).toContain("修加法");
  expect(seen).not.toContain("主人");
});

test("改动里有一行特别长，翻得过去，后面的文件看得到", async () => {
  const lab = await open({ codex: `head -c 40000 /dev/zero | tr '\\0' x > a.min.js; echo "看得到我" > b.txt; git add a.min.js b.txt; git commit -qm 压缩包; say "提交：$(git rev-parse --short HEAD)"` });
  await lab.act({});
  await lab.done(1);
  const seen: number[] = [];
  let all = "";
  for (let from = 1; from; ) {
    const text = await lab.look({ job: "J1", from_line: from });
    seen.push(from); all += text; from = Number(/下次从第 (\d+) 行/.exec(text)?.[1] ?? 0);
    expect(seen).not.toContain(from);
  }
  expect(all).toContain("没显示完");
  expect(all).toContain("看得到我");
  expect(await lab.look({ job: "J1", from_line: 999 })).toContain("没有第 999 行");
});

test("漏提交单独列一行，只列这次留下的，主人原有暂存和新文件都不算", async () => {
  const at = owner();
  writeFileSync(join(at.project, "别的.js"), "// 主人的\n");
  git(at.project, "add", "别的.js");
  writeFileSync(join(at.project, "草稿"), "主人");
  const lab = await open({ codex: `${FIX}; git add add.js; echo 新文件 > new.txt` }, at);
  await lab.act({});
  const { result } = await lab.done(1);
  expect(result.split("\n").filter(line => line.startsWith("本次还有改动没提交"))).toEqual(["本次还有改动没提交：add.js、new.txt"]);
  expect(result).not.toContain("别的.js");
  expect(result).not.toContain("草稿");
});

test("主人点名用哪个就用哪个；没点名用排在前面的；没装的说没有", async () => {
  const both = await open({ codex: "say 我是甲", claude: "say 我是乙" });
  await both.act({ agent: "claude" });
  expect((await both.done(1)).result).toContain("我是乙");
  await both.act({});
  expect((await both.done(2)).result).toContain("我是甲");
  both.bench.dispose();
  const one = await open({ codex: "say 我是甲" });
  const none = await one.act({ agent: "claude" });
  expect([none.ok, none.text.includes("Claude")]).toEqual([false, true]);
  one.bench.dispose();
  // 装了但用不了的，把原因说出来。
  const at = owner();
  const broken = codePackage({ dir: join(at.home, "code"), home: at.home, rules: () => ({}), coders: () => [{ ...scripted("claude", "say 不该开工"), problem: () => "没装 herdr" }] });
  now = await bench({ packages: [broken] });
  expect(() => now!.core.jobs.start("code", "改", { byOwner: true }, { project: at.project, agent: "claude" })).toThrow("没装 herdr");
});

test("主人原来没提交的改动不算它的；它也动了同一个文件，要说出来；它自己提交的列得出", async () => {
  const at = owner();
  writeFileSync(join(at.project, "别的.js"), "// 主人正在写\n");
  const lab = await open({ codex: `${FIX}; git commit -qm 改对加法 add.js` }, at);
  await lab.act({});
  const first = (await lab.done(1)).result;
  expect(first).toContain("改对加法");
  expect(first).not.toContain("本次还有改动没提交");
  expect(first).toContain("主人原来就有 1 个文件没提交");
  expect(first).not.toContain("别的.js");
  expect(await lab.look({ job: "J1" })).toContain("a + b");
  lab.bench.dispose();
  const again = await open({ codex: `echo '// 它写的' >> 别的.js; say 好了` }, at);
  await again.act({});
  const mixed = (await again.done(1)).result;
  expect(mixed).toContain("别的.js（主人原来就在改）");
  expect(mixed).toContain("和主人原有改动混在一起：别的.js");
  expect(mixed).not.toContain("本次还有改动没提交");
});

test("没进 git 的新文件也看得到；密钥文件的内容不给看；不是仓库的目录也能派", async () => {
  const lab = await open({ codex: "echo 新的内容 > new.txt; echo KEY=不该看到 > .env; say 好了" });
  await lab.act({});
  await lab.done(1);
  const diff = await lab.look({ job: "J1" });
  expect(diff).toContain("+新的内容");
  expect(diff).not.toContain("不该看到");
  mkdirSync(join(lab.home, "随手写的"));
  await lab.act({ project: "~/随手写的" });
  expect((await lab.done(2)).result).toContain("不是 git 仓库");
  expect(existsSync(join(lab.home, "随手写的/new.txt"))).toBe(true);
});

test("别人提的要改代码，先出卡；只查不改的直接查，并告诉它只能看", async () => {
  const lab = await open({ codex: `say "$MODE"` });
  expect((await lab.act({}, "other")).state).toBe("card");
  const { core } = lab.bench;
  expect(core.store.all("select id from jobs")).toEqual([]);
  expect(core.gate.preview(core.gate.open()[0])).toContain("项目甲");
  const id = core.jobs.start("code_look", "为什么算错", { byOwner: false }, { project: lab.project });
  expect((await lab.done(id)).result).toContain("look");
});

test("代码的事都派出去，推送和上线也是：主人说的留 5 秒能取消，别人提的、后续自己想到的出卡；卡上写明会推送还是上线", async () => {
  const lab = await open({ codex: `say "[$(echo "$TASK" | tr '\\n' ' ')]"` });
  const { bench } = lab, { gate } = bench.core;
  for (const [then, word] of [["push", "推送"], ["deploy", "上线"]] as const) {
    const mine = await lab.act({ task: `做完${then}`, then });
    expect(mine.state).toBe("counting");
    expect(gate.preview(gate.open().at(-1)!)).toContain(word);
    await bench.pass(6);
    await lab.done(then === "push" ? 1 : 2);
    for (const from of ["other", "follow"] as const) {
      expect((await lab.act({ task: `${from}${then}`, then }, from)).state).toBe("card");
      expect(gate.preview(gate.open().at(-1)!)).toContain(word);
    }
  }
  const stopped = await lab.act({ task: "反悔了", then: "deploy" });
  expect(stopped.state).toBe("counting");
  const last = bench.core.store.get("select max(id) id from grants")!.id;
  await bench.core.stop([`A${last}`], "主人说算了");
  await bench.pass(10);
  expect(bench.core.store.all("select id from jobs").length).toBe(2);
});

test("能不能推送、上线，由过了关口的那一栏定：没选就是不许，交代单里写了也不许；接着做的也按这一次的算", async () => {
  const lab = await open({ codex: `echo THREAD t-1; say "[$(echo "$TASK" | tr '\\n' ' ')]"` });
  await lab.act({ task: "改好顺便上线" });
  expect((await lab.done(1)).result).toContain("不推送、不发布、不部署");
  await lab.act({ task: "推上去", then: "push", project: undefined, continue: "J1" });
  await lab.bench.pass(6);
  const push = (await lab.done(2)).result;
  expect(push).toContain("推送");
  expect(push).toContain("不发布、不部署");
  expect(push).not.toContain("不推送、不发布、不部署");
  await lab.act({ task: "上生产", then: "deploy", project: undefined, continue: "J2" });
  await lab.bench.pass(6);
  expect((await lab.done(3)).result).toContain("主人同意了这一次上线");
  await lab.act({ task: "再改个字", project: undefined, continue: "J3" }, "follow");
  const next = (await lab.done(4)).result;
  expect(next).toContain("不推送、不发布、不部署"); // 上一次准的，不带到这一次
  expect(next).not.toContain("主人同意了这一次上线");
  for (const none of ["none", undefined]) expect(lab.bench.core.actions.get("job_code")!.tidy!({ task: "a", then: none })).not.toHaveProperty("then"); // 以前的长期授权照样对得上
});

test("上线上到一半玄武重启：接着做之前先查上没上成，别再上一遍", async () => {
  const lab = await open({ codex: `if [ -n "$THREAD" ]; then say "$(echo "$TASK" | tr '\\n' ' ')"; else echo THREAD t-1; echo RUN 在上线; sleep 76545; fi` });
  await lab.act({ task: "上生产", then: "deploy" });
  await lab.bench.pass(6);
  await lab.until(() => lab.row(1)!.progress.includes("在上线"));
  await lab.bench.reboot();
  expect((await lab.done(1)).result).toContain("先查清楚做没做成");
});

test("漏了的接着改：同一家接着那段对话；换一家，把之前的交代和结果交给它", async () => {
  const lab = await open({ codex: `echo THREAD t-9; say "接着[$THREAD]"`, claude: `say "接着[$THREAD] $(echo "$TASK" | tr '\\n' ' ')"` });
  await lab.act({ task: "先改加法" });
  await lab.done(1);
  await lab.act({ project: undefined, task: "再补测试", continue: "J1" }, "follow");
  expect((await lab.done(2)).result).toContain("接着[t-9]");
  await lab.act({ project: undefined, task: "换你来", continue: "J2", agent: "claude" }, "follow");
  const { result } = await lab.done(3);
  for (const part of ["接着[]", "再补测试", "换你来", "Codex"]) expect(result).toContain(part);
});

test("同一个项目一次只让一个改，主人的目录不会被两个一起改；最多两个同时跑", async () => {
  const at = owner();
  for (const name of ["乙", "丙"]) mkdirSync(join(at.home, name));
  const lab = await open({ codex: "sleep 1; say 好了" }, at);
  await lab.act({});
  const same = await lab.act({ task: "另一件" });
  expect([same.ok, same.text.includes("J1")]).toEqual([false, true]);
  expect((await lab.act({ project: "~/乙" })).ok).toBe(true);
  const third = await lab.act({ project: "~/丙" });
  expect([third.ok, third.text.includes("两个")]).toEqual([false, true]);
});

test("叫停就停，之后的结果不算；改到一半的留在原地，说得出停在哪", async () => {
  const lab = await open({ codex: "echo '// 半截' >> add.js; echo RUN 慢命令; sleep 87651; say 不该回来" });
  await lab.act({});
  await lab.until(() => running("sleep 87651") && lab.row(1)!.progress.includes("慢命令"));
  expect(await lab.bench.core.jobs.stop(1)).toContain("慢命令");
  expect(running("sleep 87651")).toBe("");
  await Bun.sleep(100);
  expect([lab.row(1)!.state, lab.row(1)!.result]).toEqual(["stopped", ""]);
  expect(readFileSync(join(lab.project, "add.js"), "utf8")).toContain("半截");
  expect(await lab.look({ job: "J1" })).toContain("半截");
});

test("它说没成就是没成，原因带回来；一声不吭退出也算没成", async () => {
  const lab = await open({ codex: "echo BAD 额度用完了", claude: "exit 3" });
  await lab.act({});
  const bad = await lab.done(1);
  expect([bad.state, bad.result.includes("额度用完了")]).toEqual(["failed", true]);
  await lab.act({ agent: "claude" });
  const silent = await lab.done(2);
  expect([silent.state, silent.result.includes("3")]).toEqual(["failed", true]);
  const { act, done } = await open({ codex: "true" });
  await act({});
  expect((await done(1)).state).toBe("failed");
});

test("跑到一半重启：还是同一个活，接上原来那段对话干完，之前改的也算它的；没说过话的那种只能算断了", async () => {
  const lab = await open({ codex: `if [ -n "$THREAD" ]; then say "接上了[$THREAD]"; else echo THREAD t-1; echo '// 半截' >> add.js; echo RUN 半截; sleep 76543; fi` , claude: "sleep 76544" });
  await lab.act({});
  await lab.until(() => lab.row(1)!.progress.includes("半截"));
  const other = lab.bench.core.jobs.start("code_look", "看看", { byOwner: true }, { project: lab.project, agent: "claude" });
  await lab.bench.reboot();
  const job = await lab.done(1);
  expect(job.state).toBe("done");
  for (const part of ["接上了[t-1]", "add.js"]) expect(job.result).toContain(part);
  expect([lab.row(other)!.state, lab.row(other)!.result.includes("重启")]).toEqual(["failed", true]);
  expect(lab.bench.core.store.all("select id from inbox where channel='code'").length).toBe(1);
});

test("主人设了不让看的、放密钥的、没有的目录，当场说做不了，不当成跑过的活", async () => {
  const at = owner();
  mkdirSync(join(at.home, ".ssh"));
  const lab = await open({ codex: FIX }, at, () => ({ block: ["~/项目甲"] }));
  for (const [project, why] of [["~/.ssh", "不让碰"], ["~/项目甲", "不让看"], ["~/没有", "没有"]]) {
    const { ok, text } = await lab.act({ project });
    expect([project, ok, text.includes(why)]).toEqual([project, false, true]);
  }
  expect(lab.bench.core.store.all("select id from jobs where state='running'")).toEqual([]);
});

test("Codex 和 Claude 都没装，就不开放", () => {
  expect(codePackage({ dir: join(root, "没有"), home: root, rules: () => ({}), coders: () => [] })).toMatchObject({ id: "code", actions: [] });
});

test("干到一半停下来等人点：马上来信说一声，活还在跑，做完再来一封", async () => {
  const lab = await open({ codex: `echo STUCK 它在问能不能跑命令; sleep 1; ${FIX}` });
  await lab.act({});
  const letters = () => lab.bench.core.store.all("select body, follows_up from inbox where channel='code' order by id");
  await lab.until(() => letters().length === 1);
  expect([lab.row(1)!.state, String(letters()[0].body).includes("它在问能不能跑命令")]).toEqual(["running", true]);
  expect((await lab.done(1)).state).toBe("done");
  expect(letters()).toHaveLength(2);
});

test("只管得住“能改”的 AI，不派它去只查不改；点名带着 @、写名字都认", async () => {
  const at = owner();
  const free: Coder = { ...scripted("codex", "say 看完了"), id: "agy", name: "Antigravity", looks: false };
  now = await bench({ packages: [codePackage({ dir: join(at.home, ".xuanwu/core/code"), home: at.home, rules: () => ({}), coders: () => [free] })] });
  const { core } = now;
  const turn = await now.turn("owner", "@agy 看看");
  expect(() => core.jobs.start("code_look", "看看", { byOwner: true, turn: turn.id }, { project: "~/项目甲", agent: "agy" })).toThrow("job_code");
  for (const agent of ["@agy", "Antigravity"]) {
    const id = core.jobs.start("code", "改", { byOwner: true, turn: turn.id }, { project: "~/项目甲", agent });
    for (let i = 0; i < 200 && core.jobs.row(id).state === "running"; i++) await Bun.sleep(20);
    expect(core.jobs.row(id).result).toContain("看完了");
  }
});

test("用谁、用哪个模型：主人这次说的，先于项目上定的，先于全局的；模型只跟着它自己那家", async () => {
  const lab = await open({ codex: 'echo THREAD t; say "甲 $HOW"', claude: 'say "乙 $HOW"' });
  const usual = { agent: "claude", model: "opus-x", effort: "high" };
  const go = async (id: number, args: Record<string, unknown>) => { lab.bench.core.jobs.start("code", "改", { byOwner: true }, { project: lab.project, ...args }); return (await lab.done(id)).result; };
  expect(await go(1, {})).toContain("甲 随便/随便");
  expect(await go(2, { usual })).toContain("乙 opus-x/high");
  expect(await go(3, { usual, model: "opus-y" })).toContain("乙 opus-y/high");
  expect(await go(4, { usual, agent: "codex" })).toContain("甲 随便/随便");
  expect(await go(5, { agent: "codex", model: "gpt-x", effort: "low" })).toContain("甲 gpt-x/low");
  // 接着做的，还是原来那家、原来那个模型。
  expect(await go(6, { project: undefined, continue: "J5", usual })).toContain("甲 gpt-x/low");
  const preview = lab.bench.core.actions.get("job_code")!.preview({ project: "~/项目甲", task: "改", agent: "codex", model: "gpt-x" });
  expect(preview).toContain("gpt-x");
});

test("项目上定的那家没装：要动手的不悄悄换别家；只是查东西、它又管不住只看不改的，换一家查", async () => {
  const at = owner();
  const coders = () => [{ ...scripted("claude", "say 我查的") }, { ...scripted("codex", "say 不该是我"), id: "hermes", name: "Hermes", looks: false }];
  now = await bench({ packages: [codePackage({ dir: join(at.home, "code"), home: at.home, rules: () => ({}), coders })] });
  const start = (kind: string, agent: string) => now!.core.jobs.start(kind, "看", { byOwner: true }, { project: at.project, usual: { agent } });
  expect(() => start("code", "codex")).toThrow("Codex");
  const id = start("code_look", "hermes");
  for (const end = Date.now() + 5000; now.core.jobs.row(id).state === "running" && Date.now() < end;) await Bun.sleep(20);
  expect(now.core.jobs.row(id).result).toContain("我查的");
});

test("同时跑几个能改，改了马上算", async () => {
  const at = owner();
  for (const name of ["乙", "丙"]) mkdirSync(join(at.home, name));
  let most = 1;
  const lab = await open({ codex: "sleep 1; say 好了" }, at, undefined, () => most);
  await lab.act({});
  const second = await lab.act({ project: "~/乙" });
  expect([second.ok, second.text.includes("一个")]).toEqual([false, true]);
  most = 3;
  expect((await lab.act({ project: "~/乙", task: "再来" })).ok).toBe(true);
  expect((await lab.act({ project: "~/丙" })).ok).toBe(true);
});
