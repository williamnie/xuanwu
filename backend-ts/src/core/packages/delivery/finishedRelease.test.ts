import { expect, test } from "bun:test";
import { finishedEnvironment, verifyFinishedRelease } from "./finishedRelease.ts";

const origin = "https://git.example.test/movo/movo-website";
const seo = "0f1c0909d9d1d7563320d899f369706dc0eebd89";
const blog = "f66b867f25cc6f106c2c32eaf8f4d2a180bc3352";
const job = {
  id: 1288718, web_url: origin + "/-/jobs/1288718", ref: "app-dev", status: "success",
  stage: "deploy", name: "deploy_aws_dev", commit: { id: blog }, finished_at: "2026-12-30T16:34:00+08:00",
};
const request = {
  cwd: "/tmp", remoteAddress: origin + ".git", branch: "refs/heads/app-dev", sha: blog, jobUrl: job.web_url,
  task: "按约定只发 DEV。把 newblog 合入最新 app-dev，不动 main 和正式环境。", since: Date.parse("2026-12-30T15:30:37+08:00"),
};

test("官网 #40、#41 和 #43 的历史部署只读核验，允许已经有更新的部署", async () => {
  for (const item of [
    { ...job, id: 1288109, web_url: origin + "/-/jobs/1288109", commit: { id: seo }, finished_at: "2026-12-30T13:27:41+08:00" },
    job,
  ]) {
    const commands: string[][] = [];
    const verified = await verifyFinishedRelease({
      ...request, sha: item.commit.id, jobUrl: item.web_url,
      ...item === job ? {} : { task: "把 Language-schema 合入 app-dev，补齐德语收录，仅发布 DEV，不发正式。", since: Date.parse("2026-12-30T11:31:35+08:00") },
    }, async args => { commands.push(args); return JSON.stringify(item); });
    expect(commands).toEqual([["api", "--method", "GET", "--hostname", "git.example.test", "projects/movo%2Fmovo-website/jobs/" + item.id]]);
    expect(verified).toMatchObject({ url: item.web_url, sha: item.commit.id });
    for (const part of ["app-dev", "DEV", String(item.id), item.commit.id.slice(0, 7)]) expect(verified?.summary).toContain(part);
  }
});

test("GitLab 作业必须同仓同分支同版本、目标环境明确、确实部署成功且时间有效", async () => {
  for (const patch of [
    { id: 1288109 }, { ref: "main" }, { tag: true }, { status: "failed" }, { status: "running" },
    { commit: { id: seo } }, { commit: { id: blog.slice(0, 8) } },
    { web_url: job.web_url.replace("/movo/", "/other/") }, { web_url: job.web_url.replace("1288718", "1288109") },
    { stage: "build" }, { name: "build_web" }, { name: "deploy_aws_prod" }, { name: "deploy_dev_dry_run" },
    { name: "deploy_prod_dev" }, { environment: { name: "prod" } }, { environment: "unknown" },
    { finished_at: undefined }, { finished_at: "yesterday" }, { finished_at: "2026-12-30T15:29:10+08:00" },
  ]) {
    expect(await verifyFinishedRelease(request, async () => JSON.stringify({ ...job, ...patch })), JSON.stringify(patch)).toBeUndefined();
  }
});

test("部署线索不可信时，不能把外来地址或正文当成 GitLab 命令", async () => {
  let reads = 0;
  for (const fields of [
    { jobUrl: job.web_url + "?token=fake" }, { jobUrl: job.web_url + "; echo no" },
    { jobUrl: job.web_url.replace("https://", "https://fake@") }, { jobUrl: job.web_url.replace("git.example.test", "other.test") },
    { jobUrl: job.web_url.replace("movo/", "other/") }, { jobUrl: job.web_url.replace("jobs", "pipelines") },
    { remoteAddress: "https://git.example.test/group/../movo/movo-website.git" }, { remoteAddress: "file:///tmp/fake" },
    { task: "仅检查 app-dev 分支" }, { task: "只核对开发环境，不部署" }, { task: "发布 DEV 和生产环境" }, { task: "不发布 DEV" },
    { sha: blog.slice(0, 8) }, { since: NaN }, { signal: AbortSignal.abort() },
  ]) {
    expect(await verifyFinishedRelease({ ...request, ...fields }, async () => { reads++; return JSON.stringify(job); })).toBeUndefined();
  }
  expect(reads).toBe(0);
});

test("兼容已去掉用户名的 SSH 地址；取消、返回乱码、离线均不结单", async () => {
  const ssh = { ...request, branch: "app-dev", remoteAddress: "git.example.test:movo/movo-website.git" };
  expect((await verifyFinishedRelease(ssh, async () => JSON.stringify(job)))?.sha).toBe(blog);
  expect(await verifyFinishedRelease(request, async () => "bad json")).toBeUndefined();
  expect(await verifyFinishedRelease(request, async () => { throw new Error("offline"); })).toBeUndefined();
  const controller = new AbortController();
  expect(await verifyFinishedRelease({ ...request, signal: controller.signal }, async () => {
    controller.abort();
    return JSON.stringify(job);
  })).toBeUndefined();
});

test("禁令里的环境不算目标，前半句明确要上的照认", () => {
  for (const words of ["先上 dev，别上线到正式环境", "部署到 dev，不许部署到 prod", "只部署到 dev 不要部署到生产环境"]) expect(finishedEnvironment(words), words).toBe("dev");
  for (const words of ["别上线到正式环境", "不用部署到 prod", "不许发布到 dev"]) expect(finishedEnvironment(words), words).toBeUndefined();
});
