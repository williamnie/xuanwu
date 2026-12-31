import { afterEach, expect, setDefaultTimeout, test } from "bun:test";
import { join } from "node:path";
import { FAR, openShop, type Round, type Shop, type ShopOptions, TASK, TEST } from "./shopFixture.ts";

/**
 * 考题：玄武和代码 AI 之间只交接一样东西，提交。
 * 目录里还有什么没提交、谁在改别的文件、测试在提交前还是提交后跑的，都不挡收活和验收。
 */
setDefaultTimeout(30_000);
let shop: Shop | undefined;
afterEach(async () => { await shop?.close(); shop = undefined; });
const open = async (options: ShopOptions) => shop = await openShop(options);

/** 最平常的一轮：改、提交、跑测试，最后报提交号。 */
const usual = ({ repo, ran }: Round) => {
  repo.edit();
  const oid = repo.commit("写明单位", "export.txt");
  ran();
  return `改好了，测试过了。\n提交：${oid}`;
};
const PNG = Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, 0, 255, 0, 1]);

for (const [title, ai] of [
  ["改完、提交、再跑测试", usual],
  ["改完、跑过测试、再提交", ({ repo, ran }) => { repo.edit(); ran(); return `好了\n提交：${repo.commit("写明单位", "export.txt")}`; }],
  ["只改一处文字，没有测试可跑", ({ repo }) => { repo.edit(); return `没跑过测试，这处没有对应的测试\n提交：${repo.commit("写明单位", "export.txt")}`; }],
  ["提交里带着一张图", ({ repo, ran }) => { repo.edit(); repo.write("icon.png", PNG); ran(); return `好了\n提交：${repo.commit("写明单位", "export.txt", "icon.png")}`; }],
  ["一次改了 40 个文件", ({ repo, ran }) => {
    const pages = Array.from({ length: 39 }, (_, i) => `pages/${i}.txt`);
    repo.edit();
    for (const page of pages) repo.write(page, "新页面\n");
    ran();
    return `好了\n提交：${repo.commit("写明单位", "export.txt", ...pages)}`;
  }],
  ["分成两个提交", ({ repo, ran }) => {
    repo.write("unit.txt", "秒\n");
    const one = repo.commit("加单位", "unit.txt");
    repo.edit(); ran();
    return `好了\n提交：${repo.short(one)}、${repo.short(repo.commit("写明单位", "export.txt"))}`;
  }],
] as Array<[string, (round: Round) => string]>) test(`${title}，验收过了就算完`, async () => {
  const x = await open({ ai });
  await x.ask();
  const seen = await x.done();
  expect(seen.candidate?.head).toBe(x.repo.head());
  expect(x.letter()).toContain(`${x.repo.short(x.repo.head())} 写明单位`);
  const over = await x.accept();
  expect([over.phase, over.limit]).toEqual(["delivered", "commit"]);
  expect(x.result()).toContain(x.repo.short(x.repo.head()));
  expect(x.result()).toContain("没推");
  expect(x.remote()).toBe(x.first);
});

const saves = (x: Shop) => x.repo.append("notes.txt", "主人又写了一行\n");
const commits = (x: Shop) => { saves(x); x.repo.commit("主人自己的提交", "notes.txt"); };
for (const [title, owner] of [["存了自己另一个文件", saves], ["提交了自己另一个文件", commits]] as const)
  for (const during of [true, false]) test(`${during ? "代码 AI 干活时" : "交活以后、验收以前"}主人${title}，不耽误验收，也不算进这件活`, async () => {
    let mine = "";
    const x = await open({ ai: async round => {
      round.repo.edit();
      if (during) owner(shop!);
      mine = round.repo.commit("写明单位", "export.txt");
      round.ran();
      await Bun.sleep(50);
      return `好了\n提交：${mine}`;
    } });
    await x.ask();
    await x.done();
    if (!during) owner(x);
    const over = await x.accept();
    expect(over.phase).toBe("delivered");
    expect(over.candidate?.head).toBe(mine);
    expect(over.candidate?.commits?.map(one => one.oid)).toEqual([mine]);
    if (during) expect(x.letter()).toContain(owner === saves ? "notes.txt" : "主人自己的提交");
    expect(x.result()).not.toContain("主人自己的提交");
  });

test("同一个文件里有主人没提交的改动，AI 只提交自己那一行，照样验收，主人的那行原样留着", async () => {
  const x = await open({
    before: repo => repo.write("export.txt", repo.read("export.txt").replace("第一行", "第一行，主人写到一半")),
    ai: ({ repo, ran }) => { repo.edit(); ran(); return `好了\n提交：${repo.commitLastLine("写明单位")}`; },
  });
  await x.ask();
  expect((await x.accept()).phase).toBe("delivered");
  expect(x.letter()).toContain("export.txt");
  expect(x.repo.git("show", "HEAD:export.txt")).not.toContain("主人写到一半");
  expect(x.repo.read("export.txt")).toContain("第一行，主人写到一半");
});

test("目录里早就堆着六百个没提交的文件，也照样派、照样验收", async () => {
  const x = await open({ ai: usual, before: repo => { for (let i = 0; i < 600; i++) repo.write(`草稿${i}.txt`, "没提交\n"); } });
  await x.ask();
  const over = await x.accept();
  expect(over.phase).toBe("delivered");
  expect(over.candidate?.paths).toEqual(["export.txt"]);
  expect(x.letter().length).toBeLessThan(6000);
});

test("同事这时往远端推了东西，只提交不推的活照样算完，信里提一句", async () => {
  const x = await open({ ai: round => { shop!.mate(); return usual(round); } });
  await x.ask();
  expect((await x.accept()).phase).toBe("delivered");
  expect(x.letter()).toContain("远端");
});

test("它没报提交号，程序把这段时间新增的提交都列出来，说清楚它没报", async () => {
  const x = await open({ ai: round => { usual(round); return "改好了"; } });
  await x.ask();
  const seen = await x.done();
  expect(seen.candidate?.commits?.map(one => one.oid)).toEqual([x.repo.head()]);
  expect(x.letter()).toContain("没报提交号");
  expect((await x.accept()).phase).toBe("delivered");
});

test("它报的提交号对不上，照实告诉玄武，不拿别的提交顶上", async () => {
  const x = await open({ ai: round => { usual(round); return `好了\n提交：${"0123456789".repeat(4)}`; } });
  await x.ask();
  const seen = await x.done();
  expect(seen.candidate?.commits).toEqual([]);
  expect(x.letter()).toContain("0123456");
  expect(x.letter()).toContain("对不上");
});

test("它照主人说的另开了一个分支：认那边的提交，信里写明在哪；要推就停下说这个分支没登记过", async () => {
  const x = await open({ legacy: true, ai: round => { round.repo.git("switch", "-qc", "fix-unit"); return usual(round); } });
  await x.ask(`${TASK}；另开一个分支改，推上去`, { then: "push" });
  const seen = await x.done();
  expect(seen.candidate).toMatchObject({ branch: "refs/heads/fix-unit", commits: [{ oid: x.repo.head() }] });
  expect(x.letter()).toContain("提交在 fix-unit 上，开工时打开的是 main");
  const over = await x.accept();
  expect(over.phase).toBe("blocked");
  expect(over.reason).toMatch(/没推：.*fix-unit/);
  expect(x.remote()).toBe(x.first);
});

test("它提交到别的分支又切了回来：说清那个提交不在这里，不当成没什么可推的", async () => {
  const x = await open({ legacy: true, ai: round => { round.repo.git("switch", "-qc", "side"); const said = usual(round); round.repo.git("switch", "-q", "main"); return said; } });
  await x.ask(`${TASK}；推上去`, { then: "push" });
  await x.done();
  expect(x.letter()).toContain("对不上");
  const over = await x.accept();
  expect(over.phase).toBe("blocked");
  expect(over.reason).toMatch(/它报的提交 .*不在 main 上.*没推/);
});

test("它的汇报写得很长，最后那行提交号也不会丢", async () => {
  const x = await open({ ai: round => usual(round).replace("\n", `\n${"这一段写得很细。\n".repeat(2000)}`) });
  await x.ask();
  const seen = await x.done();
  expect(seen.candidate).toMatchObject({ commits: [{ oid: x.repo.head() }] });
  expect(seen.candidate?.unnamed).toBeUndefined();
  expect(x.letter().length).toBeLessThan(8000);
});

test("它提交不了、说清了原因：玄武看得到原因和是哪个文件，结果写明没提交", async () => {
  const x = await open({ ai: ({ repo, ran }) => { repo.edit(); ran(); return "改好了\n没提交：提交前的检查被主人写到一半的 draft.js 拦住，没绕过"; } });
  await x.ask();
  await x.done();
  expect(x.letter()).toContain("draft.js 拦住");
  expect(x.letter()).toContain("export.txt");
  const over = await x.accept();
  expect(over.phase).toBe("delivered");
  expect(x.result()).toContain("没提交");
  expect(x.repo.head()).toBe(x.first);
});

test("主人说了别提交，它还是提交了，就停下来说；主人自己提交的不算它的", async () => {
  const words = "写明导出时间的单位，这次不要提交";
  let obey = false;
  const x = await open({ ai: round => {
    if (!obey) return usual(round);
    round.repo.edit();
    commits(shop!);
    return "改好了\n没提交：交代了不要提交";
  } });
  await x.ask(words);
  expect(await x.stopped()).toContain("不要提交");
  obey = true;
  x.repo.git("reset", "-q", "--hard", x.first);
  await x.ask(`${words}。再来一次`);
  await x.until(() => expect(x.asks).toHaveLength(2));
  await x.until(() => expect(x.now()?.phase).toBe("checking"));
  expect((await x.accept()).phase).toBe("delivered");
  expect(x.result()).toContain("没提交");
});

test("验收没过，交回原来的 AI 补；主人中间改了别的文件不碍事，前后两次的提交都算这件活的", async () => {
  const mine: string[] = [];
  const x = await open({ ai: ({ n, repo, ran }) => {
    repo.write("export.txt", repo.read("export.txt").replace(/第八行.*/, n === 1 ? "第八行，单位" : "第八行，单位是秒"));
    mine.push(repo.commit(n === 1 ? "写明单位" : "补上是秒", "export.txt"));
    ran();
    return `好了\n提交：${mine.at(-1)}`;
  } });
  await x.ask();
  await x.done();
  commits(x);
  saves(x);
  x.judge("fail", "只写了单位，没写是秒");
  await x.until(() => expect(x.asks).toHaveLength(2));
  expect(x.asks[1].prompt).toContain("没写是秒");
  expect(x.asks[1].thread).toBe("原来的对话");
  await x.until(() => expect(x.now()?.phase).toBe("checking"));
  expect(x.now()?.candidate?.commits?.map(one => one.oid)).toEqual(mine);
  expect((await x.accept()).phase).toBe("delivered");
});

test("没验成的不拦着，可结果先写没验，不能写成都弄好了", async () => {
  const x = await open({ ai: usual });
  await x.ask("写明导出时间的单位；验收：在真机上看一眼导出时间");
  const over = await x.accept("unknown", "要在真机上看，这里没有真机");
  expect(over.phase).toBe("delivered");
  const [title] = x.result().split(/[。\n]/);
  expect(title).toContain("没验");
  expect(x.result()).toContain("在真机上看一眼导出时间");
});

test("验收以前主人把那个提交退掉了，就不能再说已经弄好", async () => {
  const x = await open({ ai: usual });
  await x.ask();
  await x.done();
  x.repo.git("reset", "-q", "--hard", x.first);
  const over = await x.accept();
  expect(over.phase).toBe("blocked");
  expect(over.reason).toContain("不在");
});

test("先说需求，首轮和补做只附简短的改动边界与交付格式", async () => {
  const x = await open({ ai: usual });
  await x.ask();
  await x.done();
  expect(x.asks[0].prompt).toStartWith(TASK);
  expect(x.asks[0].prompt.length - TASK.length).toBeLessThan(110);
  x.judge("fail", "没写是秒");
  await x.until(() => expect(x.asks).toHaveLength(2));
  expect(x.asks[1].prompt).toContain("没写是秒");
  for (const { prompt } of x.asks) {
    for (const word of ["保留他人改动", "只提交本次改动", "验证", "提交：", "没提交：", "不推送"]) expect(prompt).toContain(word);
  }
});

// —— 活派到另一台电脑上 ——

test("另一台电脑上也一样：主人在那台存文件、提交别的，都不碍事", async () => {
  const x = await open({ far: true, before: repo => repo.append("notes.txt", "早就没提交的\n"), ai: async round => {
    round.repo.edit(); round.ran();
    round.repo.write("draft.txt", "主人刚写的\n");
    await Bun.sleep(50);
    return `好了\n提交：${round.repo.commit("写明单位", "export.txt")}`;
  } });
  await x.ask();
  const mine = (await x.done()).candidate?.head;
  x.repo.commit("主人自己的提交", "notes.txt");
  const over = await x.accept();
  expect(over.phase).toBe("delivered");
  expect(over.candidate?.head).toBe(mine);
  expect(x.letter()).toContain("draft.txt");
  expect(over.evidence).toMatchObject([{ command: TEST, exitCode: 0 }]);
});

test("做完了，去看提交的时候那台刚好断了，连回来接着看，不当成没弄好", async () => {
  let cut = 0;
  const x = await open({ far: true, ai: usual, async wire(method, call) {
    if (method === "core.handover" && x_working() && cut++ < 2) throw new Error("node is offline");
    return await call();
  } });
  function x_working() { return !!shop && ["capturing"].includes(shop.now()?.phase ?? ""); }
  await x.ask();
  await x.done();
  expect(cut).toBeGreaterThan(1);
  expect((await x.accept()).phase).toBe("delivered");
});

test("那台上的玄武还是老版本，开工以前就说要先更新，不派出去", async () => {
  const x = await open({ far: true, ai: usual, async wire(method, call) {
    const got = await call();
    if (method === "core.about") delete (got as { delivery?: { handover?: true } }).delivery?.handover;
    return got;
  } });
  await x.ask();
  const why = await x.stopped();
  expect(why).toContain(FAR);
  expect(why).toContain("更新");
  expect(x.asks).toHaveLength(0);
});

test("仓库是用 git worktree 拉出来的那一份，照样能派、能验收", async () => {
  const x = await open({ ai: ({ prompt: _prompt, ran }) => {
    const tree = shop!.repo.path.replace(/repo$/, "tree"), git = (...args: string[]) => Bun.spawnSync(["git", ...args], { cwd: tree }).stdout.toString().trim();
    Bun.write(join(tree, "export.txt"), "单位是秒\n");
    ran();
    git("add", "export.txt"); git("commit", "-qm", "写明单位");
    return `好了\n提交：${git("rev-parse", "HEAD")}`;
  }, before: repo => repo.git("worktree", "add", "-q", "-b", "side", join(repo.path, "../tree")) });
  await x.ask(TASK, { project: "~/tree" });
  const over = await x.accept();
  expect(over.phase).toBe("delivered");
  expect(over.candidate?.paths).toEqual(["export.txt"]);
});
