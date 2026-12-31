import { expect, test } from "bun:test";
import { testCommand } from "./changeChecks.ts";
import { assignment } from "./agentDispatch.ts";
import { changeScope, parseTask } from "./changeRequest.ts";
import { finishedEnvironment } from "./finishedRelease.ts";

test("只是提到推送、部署的修改照样能派，单独一句的对外要求摘出去", () => {
  for (const task of ["修好部署到测试环境的脚本", "通知推送到手机时标题是空的，修一下", "README 里 git push 的说明写错了", "修复发布到商店页的价格显示"]) {
    expect(parseTask(task)).toEqual({ task });
  }
  expect(parseTask("修复导出时间；推上去")).toEqual({ task: "修复导出时间" });
  expect(parseTask("修复导出时间，改完推送到远端 main 分支")).toEqual({ task: "修复导出时间" });
  expect(parseTask("修复导出时间。git push origin main")).toEqual({ task: "修复导出时间" });
  expect(parseTask("推送到手机的通知标题错了")).toEqual({ task: "推送到手机的通知标题错了" });
  expect(parseTask("推上去").error).toBeTruthy();
});

test("只有明说不提交、不推、不上线才收窄，说的是别的东西不算", () => {
  const scope = (words: string, then?: string) => changeScope("修复导出", words, then);
  for (const words of ["不要提交密钥到仓库", "不要提交空表单", "表单校验不过就不提交订单"]) expect(scope(words, "push"), words).toEqual({ limit: "push" });
  for (const words of ["先别提交", "这次不要提交代码", "do it, 不要 git commit", "改完先不提交"]) expect(scope(words, "push"), words).toEqual({ limit: "local" });
  for (const words of ["首页不要推荐旧商品", "别推送空通知给用户", "只改本地化文案"]) expect(scope(words, "push"), words).toEqual({ limit: "push" });
  for (const words of ["先别推", "不要推到远端", "不要 git push", "只改本地"]) expect(scope(words, "push"), words).toEqual({ limit: "commit" });
  expect(scope("不要发布重复的公告", "deploy")).toEqual({ limit: "deploy" });
  expect(scope("推上去但先不要上线", "deploy")).toEqual({ limit: "push" });
  for (const words of ["不要写入空日志", "不要改文件名的大小写"]) expect(scope(words).error, words).toBeUndefined();
  for (const words of ["只看不改", "先别改代码", "不要改文件"]) expect(scope(words).error, words).toBeTruthy();
});

test("常见写法的检查命令都认；看不出结果的照样不认", () => {
  for (const command of ["bun test a.test.ts", "/bin/zsh -lc 'bun test a.test.ts'", `bash -lc "cd app && npm test"`, "cd backend-ts && bun test", "npm --prefix frontend test",
    "npm --prefix=frontend run test:unit", "pnpm -C web lint", "yarn --cwd web test", "bun --cwd web test", "bun run typecheck", "bunx tsc --noEmit", "npx vitest run", "npx eslint src",
    "CI=1 bun test", "timeout 300 bun test", "bun test 2>&1", "bun test 2>&1 && go test -v ./...", "bun run lint && bun test"]) expect(testCommand(command), command).toBe(true);
  for (const command of ["bun test --help", "bun test | tail", "bun test; true", "bun test || true", "echo ok && true", "cd app", "bun test && rm -rf x", "bash -lc 'bun test | tail -5'",
    "bun test $(cat x)", "bunx tsc --version", "npm run build", "npm install", "bun test > out.txt", "bunx tsc --init", "bun test # x"]) expect(testCommand(command), command).toBe(false);
});

test("点名了环境的禁令只管那个环境；同一个、说不清要上哪、笼统的都不上线", () => {
  const scope = (words: string, task = words) => changeScope(task, words, "deploy").limit;
  for (const words of ["部署到 dev，不要部署到生产", "先上 dev，别上线到正式环境", "发布到测试环境，生产环境不要部署", "部署到 dev，不要部署到 生产 和 预发",
    "上 DEV，不允许发布到 prod", "只部署到 dev 不要部署到生产", "部署到 dev，不要部署到 dev 以外的环境"]) expect(scope(words), words).toBe("deploy");
  for (const words of ["不要部署到 dev", "部署到 dev，不要部署到 dev", "部署到 dev，不要部署到  DEV 环境", "上生产环境，别上线到正式环境", "修好就上线，不要部署到生产",
    "部署到 dev，不要上线", "部署到 dev，先别部署", "不要部署", "不要部署代码", "不要部署到远端", "上次部署到 dev 失败了，不要部署到生产",
    "部署到 dev 和生产，不要部署到生产", "从 dev 分支合入，不要部署到生产", "部署到 dev 分支，不要部署到生产", "修好部署测试脚本，不要部署到生产", "部署到生产，不要部署到 dev 以外的环境"]) expect(scope(words), words).toBe("push");
});

test("模型写的任务改不了主人的限制", () => {
  expect(changeScope("更新首页，部署到 dev", "更新首页，不要部署到生产", "deploy").limit).toBe("push");
  expect(changeScope("更新首页，部署到生产", "部署到 dev，不要部署到生产", "deploy").limit).toBe("push");
  expect(changeScope("更新首页，部署到 staging", "部署到 dev，不要部署到生产", "deploy").limit).toBe("push");
  expect(changeScope("更新首页，部署到 dev，不要部署到生产", "部署到生产", "deploy").limit).toBe("push");
  expect(changeScope("更新首页，部署到 dev，不要部署到生产", "修好就上线", "deploy").limit).toBe("deploy");
  expect(changeScope("更新首页并上线", "部署到 dev，不要部署到生产", "deploy").limit).toBe("deploy");
  expect(changeScope("更新首页，部署到 dev，不要部署到生产", "", "deploy").limit).toBe("deploy");
});

test("“不提交”说的是产品行为时照常交付，单独说的和点明代码的才算", () => {
  const scope = (task: string, words = "修好就上线", then = "deploy") => changeScope(task, words, then).limit;
  expect(scope("改表单：名称为空时不提交，提示错误")).toBe("deploy");
  expect(scope("按钮改成点两下不提交", "改好推上去", "push")).toBe("push");
  for (const task of ["名称为空时，不提交，提示错误", "用户没填邮箱时不要提交，给出提示", "校验不过就不提交。", "点击取消后不提交", "如果表单为空，不要提交"]) expect(scope(task), task).toBe("deploy");
  for (const words of ["不要提交", "修好导出但不要提交", "改好后先不要提交", "这次修改不要提交", "代码先不提交", "只改首页不要提交", "改完先不提交",
    "修复表单校验，不要提交", "修复表单校验但不要提交", "修复表单校验 不要提交", "用户反馈首页错位，先不要提交", "暂时不要提交", "当前分支不要提交", "如果测试没过，不要提交", "- 改首页\n- 不提交",
    "名称为空时不要提交代码", "名称为空时不提交，提示错误。代码不要提交", "改表单 不要 commit", "不要提交到主分支"]) expect(scope(words, words), words).toBe("local");
});

const assign = (words: string, task: string, then: string | undefined = "deploy") => assignment(task, { then }, { from: "owner", words, dispatch: "release", turn: 1, name: "主人", byOwner: true, mails: [] });

test("一句里写了几个环境、几条禁令，逐个都看；理不清就不上线", () => {
  const words = "部署到 dev，不要部署到生产";
  for (const task of ["部署到 dev 并部署到生产", "修复后部署到 dev 然后上线到正式环境", "部署到 dev 再上线", "部署到 dev 之后发布到官网", "部署到 dev，生产也上线",
    "部署到 dev 和生产", "刚才部署到 dev 了再部署到生产", "部署到 dev 和 staging", "部署到 dev 并 deploy to prod"]) expect(assign(words, task).dispatch, task).not.toBe("deploy");
  for (const owner of ["部署到 dev，不要部署到生产也不要部署到 dev", "部署到 dev，不要部署到生产和 dev", "部署到 dev，不要部署到生产，dev 也不要",
    "部署到 dev，不要部署到生产，别上 dev", "部署到 dev 然后上线，不要部署到生产", "不要部署到生产只部署到 dev 再发布到官网"]) expect(assign(owner, "修复首页").dispatch, owner).not.toBe("deploy");
  for (const task of ["部署到 dev", "修复首页", "修复首页并上线", "测试通过后部署到 dev", "修复线上问题后部署到 dev", "从 app-dev 合入，部署到 dev"]) expect(assign(words, task).dispatch, task).toBe("deploy");
  expect(assign("部署到 dev，不要部署到生产也不要部署到预发", "修复首页").dispatch).toBe("deploy");
});

test("只上已有版本的活，补上环境限制后还是不许改代码", () => {
  for (const task of ["部署到 dev", "上线"]) {
    const got = assign("部署到 dev，不要部署到生产", task);
    expect(got, task).toMatchObject({ shipOnly: true, dispatch: "deploy", limit: "deploy" });
    expect(got.task).toContain("不要部署到生产");
  }
  expect(assign("部署到 dev，不要部署到生产", "修复首页").shipOnly).toBeUndefined();
});

test("主人不让提交的各种说法都算，只有明确在说界面反应的才放过", () => {
  for (const words of ["修复超时问题但不要提交", "今天不提交", "修复后不提交", "先别提交 等我确认", "修复点击无反应但不要提交", "修复表单校验失败的提示不要提交", "名称为空，不提交",
    "当天的改动先不提交", "分两次改，第一次不提交", "测试时不提交", "如果校验失败的测试没过，不要提交", "修复名称为空时报错后不提交",
    "登录页空白的问题不要提交", "点击保存后先不要提交", "点击保存后暂不提交", "点击保存 不要提交", "点击保存后不提交，等我确认"]) for (const then of ["deploy", "push", undefined])
    expect(assign(words, "修复首页", then).limit, `${words} ${then}`).toBe("local");
});

test("省掉“到”和“环境”的说法也算要上那里，对不上主人说的就不上线；QA、UAT、测试各是各的", () => {
  const dev = "部署到 dev，不要部署到生产";
  for (const task of ["修复后上线生产", "修复后部署生产", "发布生产", "先上 dev，然后上生产", "部署一下生产", "部署到 dev 再上正式", "上线预发", "部署到 dev 并发布测试", "部署生产数据库", "推到生产", "更新线上"])
    expect(assign(dev, task).dispatch, task).not.toBe("deploy");
  for (const task of ["给首页加上测试", "修复部署测试脚本", "补上开发文档，部署到 dev", "修复发布测试用例后部署到 dev", "修复线上问题后部署到 dev", "发现生产环境报错，修好部署到 dev"]) expect(assign(dev, task).dispatch, task).toBe("deploy");
  // 这些词不能反过来当成主人说清了要上哪。
  for (const words of ["加上测试，不要部署到生产", "修复部署测试脚本，不要部署到生产", "部署到 dev，然后上测试，不要部署到生产"]) expect(assign(words, "修复首页").dispatch, words).not.toBe("deploy");
  expect(assign("部署到测试环境，不要部署到生产", "部署测试和生产").dispatch).not.toBe("deploy");

  const places = ["QA", "UAT", "test", "staging", "dev"];
  for (const want of places) for (const task of places)
    expect(assign(`部署到 ${want}，不要部署到生产`, `修复后部署到 ${task}`).dispatch === "deploy", `${want} ${task}`).toBe(want === task);
  expect(assign("部署到 QA，不要部署到 UAT", "修复首页").dispatch).toBe("deploy");
  for (const [want, task] of [["test", "测试环境"], ["预发环境", "staging"], ["开发环境", "development"]]) expect(assign(`部署到 ${want}，不要部署到生产`, `部署到 ${task}`).dispatch, want).toBe("deploy");
  for (const want of places) expect(finishedEnvironment(assign(`部署到 ${want}，不要部署到生产`, "修复首页").original), want).toBe(want === "staging" ? "stage" : want.toLowerCase());
});
