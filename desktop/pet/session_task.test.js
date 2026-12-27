import { test, expect } from "bun:test";
import { readFileSync } from "node:fs";

const source = readFileSync(new URL("web/pet.js", import.meta.url), "utf8");
const form = source.slice(source.indexOf("function createReviewForm"), source.indexOf("function sessionTalk"));
for (const mode of ["takeover", "watch"]) test("桌宠本人会话收下原回执且不重复派发 " + mode, async () => {
  const fields = new Map(), records = new Map(), sent = [], sha = "a".repeat(40);
  const node = () => ({ value: "", append() {}, setAttribute(name, label) { if (name === "aria-label") fields.set(label, this); } });
  const document = { createElement: node }, state = { conn: { state: "online" } };
  const localStorage = { getItem: key => records.get(key), setItem: (key, value) => records.set(key, value), removeItem: key => records.delete(key) };
  let submit;
  const go = { async call(name, ...args) {
    if (name === "ReviewScope") return "fixture";
    if (name === "ReviewCommits") return JSON.stringify({ subjectKey: "session:key", version: "v1", commits: [{ sha, title: "说明" }] });
    if (name === "ReviewReceipt") return JSON.stringify({ state: "applied", subjectKey: "session:key", requestId: args[0], result: { todoId: 5, rev: 1 } });
    sent.push([name, ...args]);
    throw new Error("回执丢失");
  } };
  const make = new Function("document", "state", "localStorage", "go", "makeChip", "Option",
    'const newMessageId = () => "request-task";' + form + 'return createReviewForm;')(
    document, state, localStorage, go, () => submit = node(), function() {});
  make("session:key", mode);
  await Bun.sleep(0);
  if (mode === "takeover") fields.get("接下来要改什么").value = "补完说明";
  else {
    fields.get("从哪个提交往后等").value = sha;
    fields.get("要等的文件").value = "docs/a.md";
    fields.get("最晚报告时间").value = "2099-04-12T10:00";
  }
  await submit.onclick();
  expect(sent).toEqual([[mode === "watch" ? "WatchNext" : "TakeoverSession", "session:key", "v1", "request-task",
    ...mode === "watch" ? ["docs/a.md", sha, new Date("2099-04-12T10:00").getTime()] : ["补完说明"]]]);
  expect(records.size).toBe(0);
  expect(submit.hidden).toBe(true);
});
