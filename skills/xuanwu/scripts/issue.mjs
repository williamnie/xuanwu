#!/usr/bin/env node
// 给玄武提 issue。只能看、建、改待定的；开始和取消由主人定。
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

const HELP = `用法：
  node issue.mjs list [--status triage|queued|doing|needs_user|done|cancelled] [--project 项目名或目录的一部分]
  node issue.mjs show "Issue #3"
  node issue.mjs create plan.json      一批一起建，写 - 就从标准输入读
  node issue.mjs edit "Issue #3" change.json   只能改待定的，没写到的不动

plan.json 是一个列表，每个写：
  title    一行，做完以后看得到的结果
  body     正文，一定要有验收标准
  key      可选，自己起的代号，给这一批里别的 issue 依赖用
  after    可选，要等哪几个完成，写代号或 Issue #3
  then     可选，做完以后：push 推送，deploy 上线。用户要的才写
  project  可选，项目名或目录，不写就是现在这个仓库
  machine  可选，用户点名要在哪台电脑上做才写
  agent    可选，点名谁做，例如 codex`;
const die = (code, text) => { console.error(text); process.exit(code); };
const [act, ...rest] = process.argv.slice(2);
if (!["list", "show", "create", "edit"].includes(act)) die(act && !/^(-h|--help|help)$/.test(act) ? 2 : 0, HELP);

const json = path => {
  if (!path) die(2, HELP);
  try { return JSON.parse(readFileSync(path === "-" ? 0 : path, "utf8")); } catch (error) { return die(2, `${path} 读不出来：${error.message}`); }
};
const option = name => { const at = rest.indexOf(`--${name}`); return at < 0 ? undefined : rest[at + 1]; };
const here = () => { try { return execFileSync("git", ["rev-parse", "--show-toplevel"], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim(); } catch { return process.cwd(); } };

const { CLAUDECODE, CLAUDE_CODE_SESSION_ID, CODEX_THREAD_ID } = process.env;
const body = { act, by: CODEX_THREAD_ID ? "Codex" : CLAUDECODE || CLAUDE_CODE_SESSION_ID ? "Claude" : "命令行", session: CODEX_THREAD_ID ?? CLAUDE_CODE_SESSION_ID };
if (act === "list") Object.assign(body, { status: option("status"), project: option("project") });
if (act === "show") body.issue = rest[0] ?? die(2, HELP);
if (act === "create") {
  const list = [json(rest[0])].flat();
  body.issues = list.map(one => ({ ...one, ...(one.project || one.machine ? {} : { project: here() }) }));
}
if (act === "edit") Object.assign(body, json(rest[1]), { act, issue: rest[0] });

const file = join(homedir(), ".xuanwu/issues.json");
let key;
try { key = JSON.parse(readFileSync(file, "utf8")); } catch { die(1, `没有 ${file}。这台电脑还没接上玄武，或者玄武还是老版本，告诉用户`); }
let answer;
try {
  answer = await fetch(`${key.hub}/api/outside/issues`, { method: "POST", headers: { authorization: `Bearer ${key.token}`, "content-type": "application/json" }, body: JSON.stringify(body), signal: AbortSignal.timeout(30_000) });
} catch { die(1, `连不上玄武（${key.hub}）。它没开着，或者不在同一个网络里。先别反复试，告诉用户`); }
const got = await answer.json().catch(() => ({}));
if (!answer.ok) die(1, answer.status === 401 ? "凭据不对，可能这台电脑被撤掉了，告诉用户" : `没办成：${got.message ?? answer.status}`);
console.log(got.text);
