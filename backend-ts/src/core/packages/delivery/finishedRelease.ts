import { execFile } from "node:child_process";
import { environment } from "./deploymentRead.ts";

interface Input {
  cwd: string; remoteAddress: string; task: string; branch: string; sha: string;
  jobUrl: string; since: number; signal?: AbortSignal;
}
type Read = (args: string[], signal?: AbortSignal) => Promise<string>;

/** 只认明确要求的环境。不能把 app-dev 这样的分支名、网址或禁令当作上线目标。 */
export function finishedEnvironment(task: string): string | undefined {
  const words = task.split(/\n\n项目 [^\n]+ 的名片/, 1)[0]
    .replace(/https?:\/\/[^\s，。；,;]+/gi, " ")
    .replace(/[a-z0-9._]+(?:[/-][a-z0-9._-]+)+/gi, " ");
  const targets = words.split(/[。；，,;\n]/).filter(row =>
    !/(?:不要|不动|禁止|别碰|不得|不发|不准|不部署|不上线|别发|暂不|先别|不允许)/.test(row)
    && /(?:发布|(?<!开)发(?:到|至)?\s*(?:dev|prod|stag|test|qa|uat|正式|开发|生产|预发|测试)|部署|上线|上到|上\s*[a-z]|deploy|release)/i.test(row));
  return environment(targets.join(" "));
}

/** 只从开工时记录的远端取主机和仓库。会话提供的链接只能补作业号。 */
function repository(address: string) {
  const scp = /^(?:git@)?([\w.-]+):([\w.-]+\/[\w./-]+)$/.exec(address);
  const raw = scp ? "ssh://" + scp[1] + "/" + scp[2] : address;
  if (!/^(?:https|ssh):\/\//.test(raw) || /[\s?#%\\]|\/\.{1,2}\//.test(raw)) return;
  const url = URL.parse(raw);
  if (!url || !/^[a-z0-9][a-z0-9.-]*$/i.test(url.hostname) || url.password || url.username && url.protocol !== "ssh:") return;
  const project = url.pathname.slice(1).replace(/\.git$/, "");
  if (!project.includes("/") || !project.split("/").every(segment => /^[\w.-]+$/.test(segment) && segment !== "." && segment !== "..")) return;
  return { host: url.protocol === "ssh:" ? url.hostname : url.host, project };
}

// 不进项目目录，不执行仓库里的脚本，也不传可跨主机使用的环境令牌。
const readGitLab: Read = (args, signal) => new Promise((resolve, reject) => {
  const { PATH, HOME, XDG_CONFIG_HOME, GLAB_CONFIG_DIR } = process.env;
  execFile("glab", args, {
    cwd: "/", env: { PATH, HOME, XDG_CONFIG_HOME, GLAB_CONFIG_DIR, NO_COLOR: "1", GLAB_NO_UPDATE_NOTIFIER: "1" },
    signal, encoding: "utf8", timeout: 8_000, killSignal: "SIGKILL", maxBuffer: 256 * 1024,
  }, (error, output) => error ? reject(error) : resolve(output));
});

/** 核实当时的发布事实，不声称这个版本仍在线。只要有一项对不上，就不给结单依据。 */
export async function verifyFinishedRelease(input: Input, read: Read = readGitLab): Promise<{ summary: string; url: string; sha: string } | undefined> {
  const { jobUrl, since, sha, signal } = input;
  if (signal?.aborted || !Number.isSafeInteger(since) || since < 0 || !/^(?:[0-9a-f]{40}|[0-9a-f]{64})$/.test(sha)) return;
  const repo = repository(input.remoteAddress), target = finishedEnvironment(input.task);
  const branch = input.branch.replace(/^refs\/heads\//, ""), id = /\/-\/jobs\/([1-9]\d*)$/.exec(jobUrl)?.[1];
  if (!repo || !target || !id || !Number.isSafeInteger(Number(id)) || !/^[\w./-]+$/.test(branch)) return;
  if (jobUrl !== "https://" + repo.host + "/" + repo.project + "/-/jobs/" + id) return;
  const endpoint = "projects/" + encodeURIComponent(repo.project) + "/jobs/" + id;
  try {
    const job = JSON.parse(await read(["api", "--method", "GET", "--hostname", repo.host, endpoint], signal));
    if (signal?.aborted || job?.id !== Number(id) || job.web_url !== jobUrl || job.status !== "success" ||
        job.tag === true || job.ref !== branch || job.commit?.id !== sha) return;
    if (typeof job.finished_at !== "string" || !(Date.parse(job.finished_at) >= since)) return;
    const deploy = /(?:^|[-_: ])(?:deploy|release)(?:$|[-_: ])/i;
    if (typeof job.name !== "string" || !deploy.test(job.name) || job.stage != null && !deploy.test(job.stage) ||
        /(?:^|[-_: ])(?:dry[-_ ]?run|build|preview|check|rollback|stop|teardown|verify)(?:$|[-_: ])/i.test(job.name)) return;
    const env = typeof job.environment === "string" ? job.environment : job.environment?.name;
    if (job.environment != null && (typeof env !== "string" || environment(env) !== target)) return;
    if (environment([job.name, job.stage, env].join(" ")) !== target) return;
    return { summary: branch + " 的 " + sha.slice(0, 8) + " 已部署到 " + target.toUpperCase() + "，作业 #" + id + " 成功。", url: jobUrl, sha };
  } catch { return; }
}
