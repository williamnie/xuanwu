import { expect, test } from "bun:test";
import type { Turn } from "../../turn.ts";
import type { Request } from "./changeRow.ts";
import type { ChangeFacts } from "./changeTypes.ts";
import { noteReleaseRead, sawRelease } from "./deploymentRead.ts";

const sha = "d1".repeat(20), before = { remoteAddress: "https://git.example.org/team/site.git" } as ChangeFacts;
function check(task: string, name: string, status = "success", repo = "team/site", attempt = "a") {
  const turn = { from: "result", mails: [{ key: "change:a" }] } as Turn;
  noteReleaseRead(turn, "run_command", "glab api projects/22/jobs/81 --hostname git.example.org", JSON.stringify({
    id: 81, status, name, commit: { id: sha }, web_url: "https://git.example.org/" + repo + "/-/jobs/81",
  }));
  return sawRelease(turn, attempt, { original: task } as Request, before, sha);
}
test("核对实际部署作业，区分目标环境、仓库、任务和构建", () => {
  const task = "把更新合入 app-dev，发布到 Dev，不动正式站";
  expect(check(task, "deploy_aws_dev")).toBe(true);
  expect(check(task, "deploy_aws_prod")).toBe(false);
  expect(check(task, "build_dev")).toBe(false);
  expect(check(task, "deploy_aws_dev", "failed")).toBe(false);
  expect(check(task, "deploy_aws_dev", "success", "team/other")).toBe(false);
  expect(check(task, "deploy_aws_dev", "success", "team/site", "b")).toBe(false);
  expect(check("从 app-dev 合入 main，发布到正式环境", "deploy_aws_prod")).toBe(true);
  for (const words of ["先上 dev，别上线到正式环境", "部署到 dev，不要部署到生产", "只部署到 dev 不要部署到生产环境", "上 dev，不允许发布到 prod", "发布到 dev，生产环境不要部署"]) {
    expect(check(words, "deploy_aws_dev"), words).toBe(true);
    expect(check(words, "deploy_aws_prod"), words).toBe(false);
  }
  for (const words of ["别上线到正式环境", "不许部署到 prod", "不用上线到生产环境"]) expect(check(words, "deploy_aws_prod"), words).toBe(false);
});
