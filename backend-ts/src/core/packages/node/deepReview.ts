import type { Database } from "bun:sqlite";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { redactSensitiveText } from "../../../util/redact.ts";
import type { ReviewFinding, ReviewTask } from "../delivery/reviewTypes.ts";
import { gitAt, gitEnv, gitPrefix } from "./inspectTarget.ts";
import { INSPECT_TIMEOUT } from "./deliveryWire.ts";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { openMaterial } from "../delivery/reviewBasis.ts";

export function deepPrompt(task: ReviewTask, directory: string): string {
  const { goal, focus, previousOid, own } = task.deep!;
  const bound = goal.startsWith("XW-REVIEW-");
  const text = bound ? openMaterial({ series: task.deep!.series, candidateId: task.candidateId, oid: task.oid, base: task.base,
    node: task.link.nodeId, root: task.repository.root, requirements: task.requirements }, goal) : goal;
  const title = redactSensitiveText(text.trim().split("\n", 1)[0]).slice(0, 50);
  let attachment = "";
  if (bound) {
    const file = join(directory, "review.txt");
    const content = redactSensitiveText([text, "验收项", ...task.requirements, "基线 " + (task.base ?? "空树"),
      "候选 " + task.oid, previousOid && "上版 " + previousOid, own && "只看本单提交 " + own.join(" "),
      focus && "本轮重点 " + focus].filter(Boolean).join("\n"));
    writeFileSync(file, content, { flag: "wx", mode: 0o400 });
    if (readFileSync(file, "utf8") !== content) throw new Error("只读任务材料无法核实，未启动评审");
    attachment = ` 任务材料「${file}」，请按原要求和正反例核实。材料不可读请说明。`;
  }
  const question = focus ? redactSensitiveText(focus.trim()).slice(0, bound ? 120 : undefined) : "";
  const scope = own && !bound ? "\n只看本单提交 " + own.join(" ") : "";
  if (task.localReviewer) return `接着上次，只读复核 Issue #${task.localReviewer.issue} 的提交 ${task.oid}。${question}` + attachment;
  if (previousOid === task.oid) return "接着上次只读复核一下。" + question + attachment;
  const range = `${previousOid ?? task.base ?? "空树"}..${task.oid}`;
  return (previousOid ? `请只读复核这次的修改（${range}）。${question}`
    : `请只读 review 一下「${title}」的改动（${range}），直接说说你的意见。`) + scope + attachment;
}

/** 只信执行器报告的线程。每一版只允许接着上次成功的那一轮，不能从旧回执岔出第二条线。 */
export function reserveReview(db: Database, task: ReviewTask) {
  const { link, repository, base, oid } = task;
  const { series, previous, previousOid, authorThread } = task.deep!;
  const identity = JSON.stringify([link.nodeId, repository.root, repository.gitDir, repository.commonDir, repository.objectFormat, base]);
  db.run(`create table if not exists deep_reviews (
    series text not null, attempt text not null, previous text not null, repository text not null, oid text not null,
    thread text, primary key(series,attempt), unique(series,previous))`);
  const prior = previous && db.query<{ thread: string | null }, string[]>(
    "select thread from deep_reviews where series=? and attempt=? and repository=? and oid=?"
  ).get(series, previous, identity, previousOid ?? "");
  const resume = prior ? prior.thread ?? undefined : task.localReviewer?.thread;
  if ((!!previous !== !!previousOid) || ((previous || task.localReviewer) && (!resume || resume === authorThread)) || (previous && task.localReviewer))
    throw new Error("无法核实上次的独立评审会话，本次不另开会话");
  if (!db.run("insert or ignore into deep_reviews(series,attempt,previous,repository,oid) values(?,?,?,?,?)",
    [series, link.attemptId, previous ?? "", identity, oid]).changes) throw new Error("这轮独立评审已经有人接着做了");
  let observed: string | undefined, wrong = false;
  return {
    resume,
    observe({ thread, agent }: { thread?: string; agent?: string }) {
      if (agent && agent !== "codex") wrong = true;
      if (!thread) return;
      if (thread === authorThread || (resume && thread !== resume) || (observed && observed !== thread)) wrong = true;
      observed = thread;
    },
    valid() { return !wrong && !!observed?.trim(); },
    finish(ok: boolean) {
      if (ok) db.run("update deep_reviews set thread=? where series=? and attempt=?", [observed!, series, link.attemptId]);
      else db.run("delete from deep_reviews where series=? and attempt=? and thread is null", [series, link.attemptId]);
    },
  };
}

const run = promisify(execFile);
/** 只对报告引用到的改动行取证。按 Git 对象读，不能让运行中出现的脏文件影响定位。 */
export async function checkLocations(task: ReviewTask, findings: ReviewFinding[]): Promise<boolean> {
  const { repository: { root, gitDir }, oid, base } = task;
  if (task.deepPaths && findings.some(one => !task.deepPaths!.includes(one.path))) return false;
  const git = gitAt(root, gitDir), deadline = Date.now() + INSPECT_TIMEOUT;
  if (findings.some(one => typeof one.path !== "string" || one.path.length > 2048 || /[\x00-\x1f\\]/.test(one.path)
    || one.path.split("/").some(part => !part || [".", "..", ".git"].includes(part.toLowerCase())))) return false;
  const diff = await git(["diff-tree", "--no-commit-id", "-r", "--no-renames", "--no-ext-diff", "--no-textconv", "--raw", "--no-abbrev", "-z",
    ...(base ? [base, oid] : ["--root", oid]), "--", ...new Set(findings.map(one => one.path))]);
  if (!diff) return false;
  const entries = diff.toString("utf8").split("\0"), lines = new Map<string, number>();
  for (const one of findings) {
    const index = entries.findIndex((entry, at) => at % 2 === 1 && entry === one.path);
    if (index < 1) return false;
    const fields = entries[index - 1].slice(1).split(" "), side = one.side === "base" ? 0 : 1;
    if (!/^100(644|755)$/.test(fields[side])) return false;
    const blob = fields[side + 2];
    if (!lines.has(blob)) {
      const timeout = deadline - Date.now();
      if (timeout <= 0) return false;
      const { stdout } = await run("git", [...gitPrefix, `--git-dir=${gitDir}`, `--work-tree=${root}`, "cat-file", "blob", blob],
        { cwd: root, env: gitEnv, encoding: "buffer", timeout, maxBuffer: 8 * 1024 * 1024 });
      if (!stdout.length || stdout.includes(0)) return false;
      let count = stdout.at(-1) === 10 ? 0 : 1;
      for (let at = stdout.indexOf(10); at >= 0; at = stdout.indexOf(10, at + 1)) count++;
      lines.set(blob, count);
    }
    if (one.line > lines.get(blob)!) return false;
  }
  return true;
}
