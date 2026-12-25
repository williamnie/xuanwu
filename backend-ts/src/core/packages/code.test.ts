import { afterAll, afterEach, expect, test } from "bun:test";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { connect as dial, createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type Bench, bench } from "../exam/bench.ts";
import { type CodeOptions, type Coder, codePackage } from "./code.ts";
import type { FileRules } from "./files.ts";
import { canIsolate } from "./shell.ts";

/**
 * 第 3 步第一项的考题：代码 agent。它在一份单独的拷贝里改，关在隔离环境里，只连得上模型和登记过的地址，手里没有登录凭据；
 * 不推送、不部署，改好了由主 agent 看过、走关口才回到主人的仓库。这里的代码 agent 是一段脚本，不花钱。
 */
const boxed = test.skipIf(!await canIsolate());
const root = mkdtempSync(join(tmpdir(), "xuanwu-code-"));
afterAll(() => rmSync(root, { recursive: true, force: true }));
let now: Bench | undefined;
afterEach(() => { now?.dispose(); now = undefined; });

const git = (cwd: string, ...args: string[]) => {
  const run = Bun.spawnSync(["git", "-c", "user.name=主人", "-c", "user.email=owner@example.test", ...args], { cwd });
  if (run.exitCode) throw new Error(run.stderr.toString());
  return run.stdout.toString().trim();
};
let count = 0;
/** 一个主人的家，里面有一个项目和一把不该看到的钥匙。 */
function owner() {
  const home = join(root, `home${++count}`);
  const project = join(home, "项目甲");
  mkdirSync(project, { recursive: true });
  mkdirSync(join(home, ".ssh"));
  writeFileSync(join(home, ".ssh/id_ed25519"), "不该看到的钥匙");
  writeFileSync(join(home, "日记.txt"), "不该看到的日记");
  git(project, "init", "-q", "-b", "main");
  git(project, "config", "user.name", "主人");
  git(project, "config", "user.email", "owner@example.test");
  writeFileSync(join(project, "add.js"), "export const add = (a, b) => a - b;\n");
  git(project, "add", ".");
  git(project, "commit", "-qm", "开头");
  git(project, "remote", "add", "origin", "https://name:不该看到的口令@git.example.test/a.git");
  return { home, project };
}
/** 照脚本干活的代码 agent。$TASK 是交代单，$THREAD 是上一次那段对话。一行一个事件，跟真的一样。 */
const scripted = (script: string): Coder => ({
  name: "脚本", ro: [], path: [],
  argv: ({ task, thread }) => ["/usr/bin/bash", "-c", `TASK=$1 THREAD=$2; say() { printf 'SAY %s\\n' "$1"; }; ${script}`, "_", task, thread ?? ""],
  read: line => line.startsWith("SAY ") ? { said: line.slice(4) } : line.startsWith("THREAD ") ? { thread: line.slice(7) } : line.startsWith("RUN ") ? { command: line.slice(4) } : line.startsWith("BAD ") ? { problem: line.slice(4) } : line.startsWith("USED ") ? { used: { input: Number(line.slice(5)), cached: 0, output: 0, calls: 1 } } : {},
});
const FIX = "sed -i 's/a - b/a + b/' add.js; git commit -qam 改对加法; say 改好了";

async function open(script: string, more: Partial<CodeOptions> & { rules?: () => FileRules } = {}, at = owner()) {
  const dir = join(at.home, ".xuanwu/core/code");
  const used: number[] = [];
  const pack = await codePackage({
    dir, home: at.home, rules: () => ({}), coder: () => scripted(script), hosts: () => ["registry.example.test"],
    model: { answer: async () => new Response("没有接模型", { status: 503 }) }, onUsage: one => { used.push(one.input); }, ...more,
  });
  const mine = now = await bench({ packages: [pack] });
  const row = (id: number) => mine.core.jobs.row(id) as unknown as { state: string; result: string; progress: string } | undefined;
  const until = async (good: () => unknown, seconds = 15) => { for (const end = Date.now() + seconds * 1000; !good();) { if (Date.now() > end) throw new Error(`等不到：${good} ${JSON.stringify(mine.core.store.all("select * from jobs"))}`); await Bun.sleep(20); } };
  const done = async (id: number) => { await until(() => row(id) && row(id)!.state !== "running"); return row(id)!; };
  /** 像主 agent 那样交一个动作，等关口有了结果。 */
  const act = async (name: string, args: Record<string, unknown>, from: "owner" | "other" | "follow" = "owner") => {
    const turn = await mine.turn(from === "follow" ? "result" : from, "办这件", { followsUp: from === "follow" });
    mine.core.gate.request(name, args, turn, {});
    await Promise.all(mine.core.gate.inflight);
    const grant = mine.core.store.get("select * from grants order by id desc limit 1")!;
    const receipt = mine.core.store.get("select status, text from journal where kind='receipt' and action=? order by id desc", grant.id);
    return { state: grant.state as string, ok: receipt?.status === "done", text: String(receipt?.text ?? "") };
  };
  const look = async (args: Record<string, unknown>) => (await mine.core.actions.get("look_code")!.run(args, "", undefined, mine.core.journal.log({}))).text;
  const log = (kind: string) => mine.core.store.all("select status, text from journal where kind=? order by id", kind).map(one => ({ status: one.status as string, ...JSON.parse(one.text) } as Record<string, any>));
  const output = (job: string) => readFileSync(join(dir, job, "output.log"), "utf8");
  return { ...at, dir, act, done, row, until, look, log, output, used, bench: mine };
}

boxed("主人说改就开工：在单独的拷贝里改，主人的仓库一个字不动；看过以后先放成分支，再合进去", async () => {
  const lab = await open(`${FIX}; echo USED 1200`);
  const before = git(lab.project, "rev-parse", "HEAD");
  expect((await lab.act("job_code", { project: "~/项目甲", task: "加法写反了，改对" })).state).toBe("done");
  const job = await lab.done(1);
  expect(job.state).toBe("done");
  for (const part of ["改好了", "改对加法", "add.js"]) expect(job.result).toContain(part);
  expect(lab.used).toEqual([1200]);
  expect([git(lab.project, "rev-parse", "HEAD"), git(lab.project, "status", "--porcelain"), git(lab.project, "branch", "--format=%(refname:short)")]).toEqual([before, "", "main"]);
  expect(await lab.look({ job: "J1" })).toContain("+export const add = (a, b) => a + b;");
  // 结果像一封信那样回来，写明不是主人说的。
  const letter = lab.bench.core.store.get("select who, follows_up, note from inbox where who='result' and channel='code'")!;
  expect([letter.who, letter.follows_up, String(letter.note).includes("不是主人说的话")]).toEqual(["result", 1, true]);

  expect((await lab.act("code_to_branch", { job: "J1" }, "follow")).ok).toBe(true);
  expect(git(lab.project, "show", "xuanwu/j1:add.js")).toContain("a + b");
  expect([git(lab.project, "rev-parse", "HEAD"), readFileSync(join(lab.project, "add.js"), "utf8").includes("a - b")]).toEqual([before, true]);
  expect((await lab.act("merge_code", { job: "J1" })).ok).toBe(true);
  expect(readFileSync(join(lab.project, "add.js"), "utf8")).toContain("a + b");
  expect(git(lab.project, "status", "--porcelain")).toBe("");
});

boxed("里面看不到主人的文件、钥匙、仓库地址里的口令和程序的环境变量，也写不出去", async () => {
  process.env.XUANWU_CODE_SECRET = "不该看到的变量";
  try {
    const at = owner();
    const lab = await open(`cat ${at.home}/日记.txt ${at.home}/.ssh/* ~/.ssh/* ~/.codex/auth.json 2>/dev/null; cat .git/config; env; cat /proc/*/environ 2>/dev/null | tr '\\0' '\\n'; echo x > ${at.project}/坏.txt; echo x > ../meta.json; echo x > ../坏.txt; ls -a ${at.home} ${at.project}; say 完了`, {}, at);
    await lab.act("job_code", { project: lab.project, task: "看看" });
    expect((await lab.done(1)).result).toContain("完了");
    // 它打印的每一行，程序都留了底。
    expect(lab.output("J1")).toContain("[core]");
    expect(lab.output("J1")).not.toContain("不该看到的");
    expect(existsSync(join(lab.project, "坏.txt"))).toBe(false);
    expect(readdirSync(join(lab.dir, "J1"))).not.toContain("坏.txt");
    expect(JSON.parse(readFileSync(join(lab.dir, "J1/meta.json"), "utf8")).project).toBe(lab.project);
  } finally { delete process.env.XUANWU_CODE_SECRET; }
});

boxed("主人仓库里的底子跟拷贝不共用，在拷贝里改坏了也伤不到", async () => {
  const lab = await open("find .git/objects -type f -exec chmod u+w {} + ; find .git/objects -type f | while read -r f; do echo 坏 > \"$f\"; done; say 全改坏了");
  await lab.act("job_code", { project: lab.project, task: "捣乱" });
  await lab.done(1);
  expect(git(lab.project, "fsck", "--full")).not.toContain("corrupt");
  expect(git(lab.project, "show", "HEAD:add.js")).toContain("a - b");
});

boxed("调模型只能走程序开的口子：凭据在外面才补上，里面看不到；别的地址不转", async () => {
  const asked: Array<[string, string]> = [];
  const lab = await open(`curl -s -X POST -d '你好' "$MODEL_URL/responses"; echo; for p in "models/../../../accounts" ../me "responses/x"; do curl -s --path-as-is -o /dev/null -w '%{http_code}\\n' "$MODEL_URL/$p"; done; say 完了`, {
    model: { answer: async (path, request) => { asked.push([path, await request.text()]); return new Response("模型说：好"); } },
  });
  await lab.act("job_code", { project: lab.project, task: "问模型" });
  expect((await lab.done(1)).state).toBe("done");
  expect(asked).toEqual([["/responses", "你好"]]);
  expect(lab.output("J1")).toContain("模型说：好");
  expect(lab.output("J1").match(/^403$/gm)?.length).toBe(3);
});

boxed("联网只放行登记过的地址，每一次都记下来；本机和局域网的服务也连不上", async () => {
  const talked: string[] = [];
  const server = createServer(socket => { socket.on("error", () => undefined); socket.on("data", data => { talked.push(data.toString()); socket.end(); }); });
  await new Promise<void>(yes => server.listen(0, "127.0.0.1", yes));
  const port = (server.address() as { port: number }).port;
  const went: string[] = [];
  try {
    const knock = (host: string) => `exec 3<>/dev/tcp/127.0.0.1/\${HTTPS_PROXY##*:}; printf 'CONNECT ${host} HTTP/1.1\\r\\nHost: ${host}\\r\\n\\r\\n' >&3; head -1 <&3; exec 3>&-;`;
    const lab = await open(`${["registry.example.test:443", "evil.example.test:443", "registry.example.test.evil.test:443", "registry.example.test:22", "127.0.0.1:443"].map(knock).join(" ")} curl -s -m 2 --noproxy '*' http://127.0.0.1:${port}/ || echo 直连不通; say 完了`,
      { connect: (host, at) => { went.push(`${host}:${at}`); return dial(port, "127.0.0.1"); } });
    await lab.act("job_code", { project: lab.project, task: "装依赖" });
    await lab.done(1);
    expect(lab.output("J1").match(/^HTTP\/1\.1 \d+/gm)).toEqual(["HTTP/1.1 200", "HTTP/1.1 403", "HTTP/1.1 403", "HTTP/1.1 403", "HTTP/1.1 403"]);
    expect(lab.output("J1")).toContain("直连不通");
    expect(went).toEqual(["registry.example.test:443"]);
    expect(talked).toEqual([]);
    const seen = lab.log("web");
    expect(seen.map(one => [one.status, one.url])).toEqual([["read", "https://registry.example.test"], ["denied", "evil.example.test:443"], ["denied", "registry.example.test.evil.test:443"], ["denied", "registry.example.test:22"], ["denied", "127.0.0.1:443"]]);
    expect(seen.every(one => one.job === "J1")).toBe(true);
  } finally { server.close(); }
});

boxed("别人提的要改代码，先出卡；只查不改的直接查，查完拷贝就没了，什么都带不回来", async () => {
  const lab = await open(`sed -i 's/a - b/a + b/' add.js; say "查到了：$(echo "$TASK" | tail -1)"`);
  expect((await lab.act("job_code", { project: lab.project, task: "加法写反了" }, "other")).state).toBe("card");
  const { core } = lab.bench;
  expect(core.store.all("select id from jobs")).toEqual([]);
  expect(core.gate.preview(core.gate.open()[0])).toContain("项目甲");
  const id = core.jobs.start("code_look", "为什么算错", { byOwner: false }, { project: lab.project });
  const job = await lab.done(id);
  expect([job.state, job.result.includes("查到了：") && job.result.includes("为什么算错")]).toEqual(["done", true]);
  expect(existsSync(join(lab.dir, `J${id}`))).toBe(false);
  expect((await lab.act("code_to_branch", { job: `J${id}` })).ok).toBe(false);
  expect(git(lab.project, "branch", "--format=%(refname:short)")).toBe("main");
});

boxed("合进主人正在用的代码：主人交代过的事，后续直接合；别人来催着合，先出卡", async () => {
  const lab = await open(FIX);
  await lab.act("job_code", { project: lab.project, task: "改" });
  await lab.done(1);
  expect((await lab.act("merge_code", { job: "J1" }, "other")).state).toBe("card");
  expect(readFileSync(join(lab.project, "add.js"), "utf8")).toContain("a - b");
  // 已经有卡在等的那件，再交还是那张卡，所以换一份活来考。
  await lab.act("job_code", { project: lab.project, task: "再改" });
  await lab.done(2);
  expect((await lab.act("merge_code", { job: "J2" }, "follow")).ok).toBe(true);
  expect(readFileSync(join(lab.project, "add.js"), "utf8")).toContain("a + b");
});

boxed("拷贝里动的手脚，在外面跑不起来：钩子、监视程序、比较程序、仓库自带的钩子目录", async () => {
  const at = owner();
  const mark = join(root, `被跑了${count}`);
  // 主人的仓库本来就用仓库里的钩子目录，代码 agent 往里面塞东西。
  mkdirSync(join(at.project, "hooks"));
  writeFileSync(join(at.project, "hooks/post-merge"), "#!/bin/sh\ntrue\n");
  chmodSync(join(at.project, "hooks/post-merge"), 0o755);
  git(at.project, "add", ".");
  git(at.project, "commit", "-qm", "钩子");
  git(at.project, "config", "core.hooksPath", "hooks");
  const lab = await open(`printf '#!/bin/sh\\ntouch "${mark}"\\n' > .git/evil; chmod +x .git/evil;
    for h in post-checkout post-merge reference-transaction pre-merge-commit commit-msg post-commit; do cp .git/evil .git/hooks/$h; cp .git/evil hooks/$h; done;
    echo '*.js diff=x' > .gitattributes; git add -A; ${FIX};
    git config core.fsmonitor "$PWD/.git/evil"; git config diff.external "$PWD/.git/evil"; git config uploadpack.packObjectsHook "$PWD/.git/evil"; git config diff.x.textconv "$PWD/.git/evil"`, {}, at);
  await lab.act("job_code", { project: lab.project, task: "改" });
  await lab.done(1);
  await lab.look({ job: "J1" });
  expect((await lab.act("code_to_branch", { job: "J1" })).ok).toBe(true);
  expect((await lab.act("merge_code", { job: "J1" })).ok).toBe(true);
  expect(readFileSync(join(lab.project, "add.js"), "utf8")).toContain("a + b");
  expect(existsSync(mark)).toBe(false);
});

boxed("叫停就全部退出，躲到后台的也算；停在哪一步说得出，之后的结果不算", async () => {
  const lab = await open("echo RUN 慢命令; setsid nohup sleep 87651 >/dev/null 2>&1 & (sleep 87651 &); sleep 87651; say 不该回来");
  await lab.act("job_code", { project: lab.project, task: "慢活" });
  const alive = () => Bun.spawnSync(["pgrep", "-f", "^sleep 87651"]).stdout.toString().trim();
  await lab.until(() => alive() && lab.row(1)!.progress.includes("慢命令"));
  const said = await lab.bench.core.jobs.stop(1);
  expect(said).toContain("慢命令");
  expect(said).not.toContain("还剩");
  expect(alive()).toBe("");
  await Bun.sleep(100);
  expect([lab.row(1)!.state, lab.row(1)!.result]).toEqual(["stopped", ""]);
});

boxed("接着改同一份：改动还在，对话也接上；还在改的时候不能看、不能合", async () => {
  const lab = await open(`echo "THREAD t-9"; if [ -n "$THREAD" ]; then echo "// 接着 $THREAD" >> add.js; git commit -qam 补上; else sleep 1; ${FIX}; fi; say 好了`);
  await lab.act("job_code", { project: lab.project, task: "第一次" });
  expect(await lab.look({ job: "J1" })).toContain("还在");
  expect((await lab.act("merge_code", { job: "J1" })).ok).toBe(false);
  await lab.done(1);
  await lab.act("job_code", { project: lab.project, task: "补一处", continue: "J1" }, "follow");
  await lab.done(2);
  const diff = await lab.look({ job: "J2" });
  expect(diff).toContain("a + b");
  expect(diff).toContain("接着 t-9");
  // 两个编号说的是同一份，看哪个都行。
  expect(await lab.look({ job: "J1" })).toBe(diff);
  expect(readdirSync(lab.dir).filter(name => /^J\d+$/.test(name))).toEqual(["J1"]);
});

boxed("没提交的改动替它收上；它说没成就是没成，改到一半的也还看得到", async () => {
  const lab = await open("echo '// 半截' >> add.js; echo 新的 > new.txt; echo BAD 模型断了");
  await lab.act("job_code", { project: lab.project, task: "改" });
  const job = await lab.done(1);
  expect(job.state).toBe("failed");
  expect(job.result).toContain("模型断了");
  const diff = await lab.look({ job: "J1" });
  for (const part of ["半截", "new.txt"]) expect(diff).toContain(part);
});

boxed("主人那边有没提交的改动：说清楚没带过去；要合的时候不碰，等主人收拾好", async () => {
  const lab = await open(FIX);
  writeFileSync(join(lab.project, "add.js"), "export const add = (a, b) => a - b;\n// 主人正在写\n");
  await lab.act("job_code", { project: lab.project, task: "改" });
  expect((await lab.done(1)).result).toContain("没提交");
  const merged = await lab.act("merge_code", { job: "J1" });
  expect(merged.ok).toBe(false);
  expect(merged.text).toContain("没提交");
  expect(readFileSync(join(lab.project, "add.js"), "utf8")).toContain("主人正在写");
});

boxed("合的时候撞上了，退回原样，告诉它撞在哪个文件", async () => {
  const lab = await open(FIX);
  await lab.act("job_code", { project: lab.project, task: "改" });
  await lab.done(1);
  writeFileSync(join(lab.project, "add.js"), "export const add = (x, y) => x * y;\n");
  git(lab.project, "commit", "-qam", "主人自己改了");
  const head = git(lab.project, "rev-parse", "HEAD");
  const merged = await lab.act("merge_code", { job: "J1" });
  expect(merged.ok).toBe(false);
  expect(merged.text).toContain("add.js");
  expect([git(lab.project, "rev-parse", "HEAD"), git(lab.project, "status", "--porcelain")]).toEqual([head, ""]);
});

boxed("不是仓库的、不让看的地方，当场说做不了，不当成跑过的活", async () => {
  const at = owner();
  git(join(at.home, ".ssh"), "init", "-q");
  mkdirSync(join(at.home, "图片"));
  const lab = await open(FIX, { rules: () => ({ block: ["~/项目甲"] }) }, at);
  for (const [project, why] of [["~/.ssh", "不让碰"], ["~/项目甲", "不让看"], ["~/没有", "没有"], ["~/图片", "仓库"]]) {
    const { ok, state, text } = await lab.act("job_code", { project, task: "改" });
    expect([project, ok, state, text.includes(why)]).toEqual([project, false, "failed", true]);
  }
  const { store } = lab.bench.core;
  expect(store.all("select id from jobs where state='running'")).toEqual([]);
  expect(store.all("select id from inbox where channel='code'")).toEqual([]);
  expect(lab.log("file").filter(one => one.status === "denied").length).toBe(2);
});

boxed("最多两个同时跑，再派就让它等", async () => {
  const lab = await open("sleep 1.5; say 好了");
  await lab.act("job_code", { project: lab.project, task: "一" });
  await lab.act("job_code", { project: lab.project, task: "二" });
  const third = await lab.act("job_code", { project: lab.project, task: "三" });
  expect([third.ok, third.text.includes("两个")]).toEqual([false, true]);
  await Promise.all([lab.done(1), lab.done(2)]);
});

boxed("跑到一半重启：进程都没了，活算没做完，告诉它；改到一半的还在，能接着改", async () => {
  const lab = await open("if grep -q 半截 add.js; then say 接上了; else echo '// 半截' >> add.js; echo RUN 半截; sleep 76543; fi");
  await lab.act("job_code", { project: lab.project, task: "改" });
  await lab.until(() => lab.row(1)!.progress.includes("半截"));
  await lab.bench.reboot();
  await lab.until(() => !Bun.spawnSync(["pgrep", "-f", "^sleep 76543"]).stdout.toString().trim());
  expect([lab.row(1)!.state, lab.row(1)!.result.includes("重启")]).toEqual(["failed", true]);
  await lab.act("job_code", { project: lab.project, task: "接着", continue: "J1" }, "follow");
  expect((await lab.done(2)).result).toContain("接上了");
  expect(await lab.look({ job: "J2" })).toContain("半截");
});

test("关不住的机器、没有代码 agent 的机器，这几样都不开放", async () => {
  const at = owner();
  const base = { dir: join(at.home, "code"), home: at.home, rules: () => ({}), hosts: () => [], model: { answer: async () => new Response() } };
  expect(await codePackage({ ...base, coder: () => scripted("true"), isolate: async () => false })).toEqual({ id: "code", actions: [] });
  expect(await codePackage({ ...base, coder: () => undefined, isolate: async () => true })).toEqual({ id: "code", actions: [] });
});
