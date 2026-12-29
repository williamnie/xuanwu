import { afterEach, expect, setDefaultTimeout, test } from "bun:test";
import { openShop, REF, type Round, type Shop, type ShopOptions, TASK } from "./shopFixture.ts";

/**
 * 旧版已获准的开工单不能跳过验收和二次审批。
 * 考题：往外发的时候只看三样，提交对不对、主人准没准、发完是不是真的到了。
 * 目录里没提交的文件不挡推送；要上线就先列给主人看，因为线上不会有它们。
 */
setDefaultTimeout(30_000);
let shop: Shop | undefined;
afterEach(async () => { await shop?.close(); shop = undefined; });
const open = async (options: ShopOptions) => shop = await openShop({ ...options, legacy: true });
const usual = ({ repo, ran }: Round) => { repo.edit(); const oid = repo.commit("写明单位", "export.txt"); ran(); return `改好了，测试过了。\n提交：${oid}`; };
const PUSH = `${TASK}；推上去`, DEPLOY = `${TASK}；上线`;
/** 主人早先提交了、一直没推的。 */
const earlier: ShopOptions["before"] = repo => { repo.append("notes.txt", "早先写的\n"); repo.commit("主人早先的提交", "notes.txt"); };
const draft: ShopOptions["before"] = repo => repo.append("notes.txt", "写到一半\n");

/** 主人在手机上先给过一次长期授权：这个仓库这个分支，一周三次。 */
async function standing(x: Shop, kind: "push" | "deploy") {
  const { deliveryId } = x.now()!, source = x.changes().effectSource(deliveryId)!;
  const scope = await x.effects().draftScope(deliveryId, source.version, kind, { times: 3, period: "week", until: "2027-03-31" }, x.phone.name);
  expect(x.b.core.gate.approve(Number(scope.actionRef.slice(1)), x.phone.id)).toBe(true);
  return scope.actionRef;
}

for (const far of [false, true]) test(`${far ? "另一台电脑上" : "本机"}：目录里有没提交的文件、验收后主人又提交了别的，推出去的仍然只有验过的那个提交`, async () => {
  const x = await open({ ai: usual, before: draft, far });
  await x.ask(PUSH, { then: "push" });
  expect((await x.accept()).phase).toBe("ready");
  const mine = x.repo.head();
  x.repo.write("later.txt", "验收以后才写的\n");
  x.repo.commit("主人后来的提交", "later.txt");
  const plan = await x.offer("push");
  expect(plan.text).toContain(mine);
  expect(plan.text).toContain("写明单位");
  expect(plan.text).not.toContain("主人后来的提交");
  expect(plan.text).toMatch(/没提交.*notes\.txt/);
  expect(await x.approve(plan)).toMatchObject({ occurred: "yes", verified: "pass" });
  expect(x.pushed).toEqual([mine]);
  expect(x.remote()).toBe(mine);
  expect(x.repo.read("notes.txt")).toContain("写到一半");
  await x.until(() => expect(x.now()?.phase).toBe("delivered"));
});

test("验收以后主人切到了别的分支，照样能推，推的还是那个提交", async () => {
  const x = await open({ ai: usual });
  await x.ask(PUSH, { then: "push" });
  await x.accept();
  const mine = x.repo.head();
  x.repo.git("switch", "-qc", "other", x.first);
  expect(await x.approve(await x.offer("push"))).toMatchObject({ verified: "pass" });
  expect(x.remote()).toBe(mine);
});

for (const far of [false, true]) test(`${far ? "另一台电脑上" : "本机"}：底下压着主人早先没推的提交，列在卡上问一次，点了一起推`, async () => {
  const x = await open({ ai: usual, before: earlier, far });
  await x.ask(PUSH, { then: "push" });
  expect((await x.accept()).phase).toBe("ready");
  const plan = await x.offer("push");
  expect(plan.text).toContain("2 个提交");
  expect(plan.text).toMatch(/主人早先的提交.*不是这次改的/);
  expect(plan.text).not.toMatch(/写明单位.*不是这次改的/);
  expect(plan.state()).toBe("card");
  expect(x.remote()).toBe(x.first);
  expect(await x.approve(plan)).toMatchObject({ verified: "pass" });
  expect(x.remote()).toBe(x.repo.head());
});

test("有长期授权的，平常直接推；底下压着别的提交就照样问，也不占次数", async () => {
  const x = await open({ ai: round => { round.repo.write("export.txt", `第 ${round.n} 次\n`); return `好了\n提交：${round.repo.commit(`第 ${round.n} 次`, "export.txt")}`; } });
  await x.ask(PUSH, { then: "push" });
  await x.accept();
  const scope = await standing(x, "push"), plain = await x.offer("push", scope);
  expect(await x.settled(plain.effectId)).toMatchObject({ verified: "pass" });
  await x.until(() => expect(x.now()?.phase).toBe("delivered"));
  x.repo.append("notes.txt", "早先写的\n");
  x.repo.commit("主人早先的提交", "notes.txt");
  await x.ask(`${PUSH}。第二回`, { then: "push" });
  await x.until(() => expect(x.asks).toHaveLength(2));
  await x.accept();
  const mixed = await x.offer("push", scope);
  expect(mixed.state()).toBe("card");
  expect(mixed.text).toContain("主人早先的提交");
  expect(x.pushed).toHaveLength(1);
  expect(await x.approve(mixed)).toMatchObject({ verified: "pass" });
  expect(x.b.core.store.get("select count(*) n from release_scope_claims")?.n).toBe(1);
});

test("主人交代过“修好就推、不用再问”，底下压着别的提交时还是先问一次", async () => {
  const x = await open({ ai: usual, before: earlier });
  const words = `在 ${x.repo.path} 写明导出时间的单位，修好就推 origin/main，不用再问我。`;
  await x.ask(words, { then: "push", task: TASK }, x.phone.id);
  await x.done();
  x.judge();
  await x.until(() => expect(x.b.core.gate.open().some(row => row.action === "delivery_effect")).toBe(true));
  const card = x.b.core.gate.open().find(row => row.action === "delivery_effect")!;
  expect(card.state).toBe("card");
  expect(x.b.core.gate.preview(card)).toContain("主人早先的提交");
  await x.b.pass(30);
  expect(x.pushed).toHaveLength(0);
});

test("它自己说还有没提交完的：主人先前准过也先问一次，卡上写明缺哪个、为什么", async () => {
  const why = "notes.txt 里混着主人正在写的，分不开";
  const x = await open({ before: draft, ai: ({ repo, ran }) => {
    repo.edit();
    const oid = repo.commit("写明单位", "export.txt");
    repo.append("notes.txt", "导出说明也补一句\n"); ran();
    return `改好了，有一处没提交。\n提交：${oid}\n没提交：${why}`;
  } });
  await x.ask(`在 ${x.repo.path} 写明导出时间的单位，修好就推 origin/main，不用再问我。`, { then: "push", task: TASK }, x.phone.id);
  await x.done();
  x.judge();
  await x.until(() => expect(x.b.core.gate.open().some(row => row.action === "delivery_effect")).toBe(true));
  const card = x.b.core.gate.open().find(row => row.action === "delivery_effect")!, text = x.b.core.gate.preview(card);
  expect(card.state).toBe("card");
  expect(text).toContain(why);
  expect(text).not.toContain("没有自己的提交");
  await x.b.pass(30);
  expect(x.pushed).toHaveLength(0);
});

test("推以前主人把那个提交退掉了，或者远端多了、退了提交，都停下说清楚，一次也不推", async () => {
  const x = await open({ ai: usual });
  await x.ask(PUSH, { then: "push" });
  await x.accept();
  const mine = x.repo.head();
  x.repo.git("reset", "-q", "--hard", x.first);
  await expect(x.offer("push")).rejects.toThrow("不在");
  x.repo.git("reset", "-q", "--hard", mine);
  x.mate();
  await expect(x.offer("push")).rejects.toThrow("别人");
  expect(x.pushed).toHaveLength(0);
});

test("远端被人往回退过，推上去会把退掉的又带上去，停下来问", async () => {
  const x = await open({ ai: usual, before: repo => { repo.write("b.txt", "后来退掉的\n"); repo.commit("后来退掉的", "b.txt"); repo.git("push", "-q", "origin", REF); } });
  await x.ask(PUSH, { then: "push" });
  await x.accept();
  Bun.spawnSync(["git", "update-ref", REF, x.first], { cwd: x.bare });
  await expect(x.offer("push")).rejects.toThrow("退");
  expect(x.pushed).toHaveLength(0);
});

test("要推的提交里带着私钥，不推，说出是哪个文件", async () => {
  const x = await open({ ai: ({ repo }) => { repo.edit(); repo.write("deploy.pem", `-----BEGIN ${"PRIVATE"} KEY-----\nZmFrZQ==\n`); return `好了\n提交：${repo.commit("写明单位", "export.txt", "deploy.pem")}`; } });
  await x.ask(PUSH, { then: "push" });
  await x.accept();
  const why = await x.offer("push").then(plan => x.approve(plan)).then(got => got.message ?? "", (error: Error) => error.message);
  expect(why).toContain("deploy.pem");
  expect(x.pushed).toHaveLength(0);
});

test("先在本地弄好，过后才说推上去：中间主人又提交、又改了别的，也能接着推", async () => {
  const x = await open({ ai: usual });
  await x.ask();
  expect((await x.accept()).phase).toBe("delivered");
  const mine = x.repo.head();
  x.repo.append("notes.txt", "主人又写了\n");
  x.repo.commit("主人后来的提交", "notes.txt");
  x.repo.append("notes.txt", "还没写完\n");
  expect(await x.approve(await x.offer("push"))).toMatchObject({ verified: "pass" });
  expect(x.remote()).toBe(mine);
});

for (const [when, trigger] of [["验收以前", "none"], ["点推送以前", "none"], ["点推送以前", "manual"]] as const)
  test(`${when}主人自己已经推上去了：不再推一遍，${trigger === "none" ? "算做完" : "改成只差上线"}`, async () => {
    const x = await open({ ai: usual, trigger });
    await x.ask(trigger === "none" ? PUSH : DEPLOY, { then: trigger === "none" ? "push" : "deploy" });
    await x.done();
    const push = () => x.repo.git("push", "-q", "origin", REF);
    if (when === "验收以前") {
      x.repo.write("later.txt", "主人接着写的\n");
      x.repo.commit("主人后来的提交", "later.txt");
      push();
    }
    const over = await x.accept();
    if (when === "点推送以前") {
      expect(over.phase).toBe("ready");
      push();
      await expect(x.offer("push")).rejects.toThrow("不用再推");
    }
    expect(x.pushed).toHaveLength(0);
    if (trigger === "none") { expect(x.now()?.phase).toBe("delivered"); expect(x.now()?.reason).toContain("不用再推"); return; }
    expect(await x.approve(await x.offer("deploy"))).toMatchObject({ verified: "pass" });
    expect(x.online.version).toBe(x.repo.head());
  });

test("主人说过验过就推，可是推不得：不出卡，另外告诉他为什么没推", async () => {
  const x = await open({ ai: ({ repo }) => { repo.edit(); repo.write("deploy.pem", `-----BEGIN ${"PRIVATE"} KEY-----\nZmFrZQ==\n`); return `好了\n提交：${repo.commit("写明单位", "export.txt", "deploy.pem")}`; } });
  await x.ask(`在 ${x.repo.path} 写明导出时间的单位，修好就推 origin/main，不用再问我。`, { then: "push", task: TASK }, x.phone.id);
  await x.accept();
  const said = () => String(x.b.core.store.get("select body from inbox where key like 'effect-held:%'")?.body ?? "");
  await x.until(() => expect(said()).toContain("deploy.pem"));
  expect(said()).toContain("这次没推");
  expect(x.pushed).toHaveLength(0);
});

test("有一条没验的：推的那张卡上写着，推完给玄武的结果里也写着", async () => {
  const x = await open({ ai: usual });
  await x.ask(PUSH, { then: "push" });
  const over = await x.accept("unknown", "要在真机上看");
  expect(over.reason).toStartWith("还有 1 条没验");
  const plan = await x.offer("push");
  expect(plan.text).toMatch(/还没验的：.*要在真机上看/);
  expect(await x.approve(plan)).toMatchObject({ verified: "pass" });
  expect(x.shipped()).toMatch(/已推送.*还没验的：.*要在真机上看/);
});

test("没有新提交的，要推也没有可推的：照它说的原因停下，不把别的提交顶上去", async () => {
  const x = await open({ ai: ({ repo }) => { repo.edit(); return "改好了\n没提交：提交前的检查被 draft.js 拦住，没绕过"; } });
  await x.ask(PUSH, { then: "push" });
  const over = await x.accept();
  expect(over.phase).toBe("blocked");
  expect(over.reason).toContain("draft.js 拦住");
  expect(x.remote()).toBe(x.first);
});

// —— 上线 ——

test("上线以前把目录里没提交的文件列出来，说清线上不会有，点了头才上；交代代码 AI 也别带上", async () => {
  const x = await open({ ai: usual, trigger: "manual", before: repo => { draft!(repo); repo.write("new.txt", "新写的\n"); repo.write("node_modules/x.js", "1\n"); repo.write(".git/info/exclude", "node_modules/\n"); } });
  await x.ask(DEPLOY, { then: "deploy" });
  await x.accept();
  expect(await x.approve(await x.offer("push"))).toMatchObject({ verified: "pass" });
  const plan = await x.offer("deploy");
  expect(plan.text).toContain("dev");
  expect(plan.text).toMatch(/没提交.*不会上线/);
  for (const name of ["notes.txt", "new.txt"]) expect(plan.text).toContain(name);
  expect(plan.text).not.toContain("node_modules");
  expect(x.online.version).toBe("");
  expect(await x.approve(plan)).toMatchObject({ occurred: "yes", verified: "pass" });
  expect(x.online.version).toBe(x.repo.head());
  expect(x.orders.at(-1)).toContain("没提交");
  await x.until(() => expect(x.now()?.phase).toBe("delivered"));
});

test("有上线的长期授权，目录里有没提交的文件时照样先问；都提交了就不用问", async () => {
  const x = await open({ ai: usual, trigger: "manual" });
  await x.ask(DEPLOY, { then: "deploy" });
  await x.accept();
  await x.approve(await x.offer("push"));
  const scope = await standing(x, "deploy");
  x.repo.append("notes.txt", "写到一半\n");
  const asked = await x.offer("deploy", scope);
  expect(asked.state()).toBe("card");
  expect(asked.text).toContain("notes.txt");
  expect(x.online.version).toBe("");
});

test("没提交的文件正好在要打包的范围里，停下来说是哪个；提交或挪开以后能接着上", async () => {
  const x = await open({ ai: usual, trigger: "manual", build: ["export.txt", "site"], before: repo => { repo.write("site/index.txt", "首页\n"); repo.commit("首页", "site/index.txt"); repo.git("push", "-q", "origin", REF); } });
  await x.ask(DEPLOY, { then: "deploy" });
  await x.accept();
  await x.approve(await x.offer("push"));
  x.repo.write("site/index.txt", "首页，写到一半\n");
  await expect(x.offer("deploy")).rejects.toThrow("site/index.txt");
  expect(x.online.version).toBe("");
  x.repo.git("checkout", "-q", "--", "site/index.txt");
  expect(await x.approve(await x.offer("deploy"))).toMatchObject({ verified: "pass" });
});

test("点了头、还没真的上，这时要打包的文件又被改了，不上线", async () => {
  const x = await open({ ai: usual, trigger: "manual" });
  await x.ask(DEPLOY, { then: "deploy" });
  await x.accept();
  await x.approve(await x.offer("push"));
  const plan = await x.offer("deploy");
  x.repo.append("export.txt", "主人刚写的\n");
  const over = await x.approve(plan);
  expect(over.occurred).toBe("no");
  expect(over.message).toContain("export.txt");
  expect(x.online.version).toBe("");
});

test("目录已经停在别的提交上，不拿它去上线", async () => {
  const x = await open({ ai: usual, trigger: "manual" });
  await x.ask(DEPLOY, { then: "deploy" });
  await x.accept();
  await x.approve(await x.offer("push"));
  x.repo.append("notes.txt", "主人又写了\n");
  x.repo.commit("主人后来的提交", "notes.txt");
  await expect(x.offer("deploy")).rejects.toThrow("停在");
  expect(x.online.version).toBe("");
});

test("推上去就自动上线的，推以前也列出没提交的文件", async () => {
  const x = await open({ ai: usual, trigger: "auto", before: draft });
  await x.ask(DEPLOY, { then: "deploy" });
  await x.accept();
  const plan = await x.offer("push");
  expect(plan.text).toMatch(/没提交.*不会上线.*notes\.txt/);
  expect(await x.approve(plan)).toMatchObject({ occurred: "yes", verified: "pass" });
  expect(x.online.version).toBe(x.repo.head());
});

// —— 代码早就写好了，只要推或者上线 ——

const ready = ({ ran }: Round) => { ran(); return "能上，测试都过了\n没提交：没有要改的"; };
for (const [words, args] of [["上线", {}], ["把现在的 main 部署到 dev，照仓库里的说明来", { shipOnly: true }]] as const)
  test(`代码早就提交好了，主人只说“${words}”：先看清楚能不能上，再推、再上，没提交的文件照样提醒`, async () => {
    const x = await open({ ai: ready, trigger: "manual", before: repo => { earlier!(repo); draft!(repo); } });
    await x.ask(words, { then: "deploy", ...args });
    await x.done();
    expect(x.asks[0].prompt).toContain("别改代码");
    const over = await x.accept();
    expect(over.phase).toBe("ready");
    const push = await x.offer("push");
    expect(push.text).toContain("主人早先的提交");
    expect(await x.approve(push)).toMatchObject({ verified: "pass" });
    const deploy = await x.offer("deploy");
    expect(deploy.text).toMatch(/没提交.*不会上线.*notes\.txt/);
    expect(await x.approve(deploy)).toMatchObject({ verified: "pass" });
    expect(x.online.version).toBe(x.repo.head());
    await x.until(() => expect(x.now()?.phase).toBe("delivered"));
  });

test("已经推过、只差上线的，直接问上不上线，不再推一遍", async () => {
  const x = await open({ ai: ready, trigger: "manual" });
  await x.ask("上线", { then: "deploy" });
  expect((await x.accept()).phase).toBe("ready");
  const { deliveryId } = x.now()!;
  expect(x.effects().available(deliveryId, x.phone.id)?.kinds.map(one => one.kind)).toEqual(["deploy"]);
  expect(await x.approve(await x.offer("deploy"))).toMatchObject({ verified: "pass" });
  expect(x.pushed).toHaveLength(0);
  expect(x.online.version).toBe(x.first);
});

test("只说“推一下”：有没推的就推，没有就说远端已经是这版", async () => {
  const x = await open({ ai: ready, before: earlier });
  await x.ask("推一下", { then: "push" });
  await x.accept();
  expect(await x.approve(await x.offer("push"))).toMatchObject({ verified: "pass" });
  expect(x.remote()).toBe(x.repo.head());
  await x.until(() => expect(x.now()?.phase).toBe("delivered"));
  await x.ask("推上去", { then: "push" });
  await x.until(() => expect(x.asks).toHaveLength(2));
  expect((await x.accept()).phase).toBe("delivered");
  expect(x.result()).toContain("远端已经是");
  expect(x.pushed).toHaveLength(1);
});

test("没登记怎么上线的项目，说了上线也只能推，结果里直说没上线", async () => {
  const x = await open({ ai: usual });
  await x.ask(DEPLOY, { then: "deploy" });
  await x.accept();
  await x.approve(await x.offer("push"));
  await x.until(() => expect(x.now()?.phase).not.toBe("ready"));
  expect(x.now()?.reason).toContain("没上线");
  expect(x.shipped()).toContain("没上线");
});
