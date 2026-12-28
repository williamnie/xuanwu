import { expect, test } from "bun:test";
import { checkCoverage, testCommand } from "./changeChecks.ts";
import { changeScope, parseTask } from "./changeRequest.ts";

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

test("在子目录里跑的点名测试对得上；外面套一层壳不算另一次检查", () => {
  const items = (...refs: number[][]) => refs.map((one, i) => ({ requirementId: `r${i}`, verdict: "pass" as const, refs: one, reason: "过了" }));
  const record = (id: number, command: string) => ({ id, command, exitCode: 0, coversCandidate: true });
  const named = [{ id: "r0", text: "跑 backend-ts/src/a.test.ts" }];
  expect(() => checkCoverage(named, [record(1, "/bin/zsh -lc 'cd backend-ts && bun test src/a.test.ts'")], items([1]))).not.toThrow();
  expect(() => checkCoverage(named, [record(1, "cd /home/me/repo/backend-ts && bun test src/a.test.ts")], items([1]))).not.toThrow();
  expect(() => checkCoverage(named, [record(1, "cd frontend && bun test src/a.test.ts")], items([1]))).toThrow("a.test.ts");
  const two = [{ id: "r0", text: "导出" }, { id: "r1", text: "导入" }];
  expect(() => checkCoverage(two, [record(1, "bun test"), record(2, "/bin/zsh -lc 'bun test'")], items([1], [2]))).toThrow("同一份测试回执");
});
