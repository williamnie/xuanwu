import { afterEach, beforeEach, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Core } from "../../core.ts";
import { Store } from "../../db.ts";
import { issueContinuation } from "./issueChange.ts";
import { createChangeStore, createDeliveryStore } from "./store.ts";

const target = { cwd: "~/fixture", nodeId: "local" };
const issue = { id: 46, rev: 2 };
const author = { agent: "codex", thread: "original-writer" };
const resume = { ...author, jobRef: "J1" };
let home: string, store: Store, core: Core;
beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), "xw-author-"));
  store = new Store(join(home, "core.db"));
  createDeliveryStore(store);
  createChangeStore(store);
  core = { store } as Core;
});
afterEach(() => { store.close(); rmSync(home, { force: true, recursive: true }); });

function delivery(job: number, extra = {}, phase = "blocked") {
  store.insert("deliveries", {
    delivery_id: "d" + job, rev: 1, source_key: "change:issue:" + job, kind: "change", phase,
    request_json: JSON.stringify({ source: "issue", issue, target, args: { agent: author.agent }, ...extra }),
    job_id: job, attempt_id: "a" + job, version: 1, created_at: job, updated_at: job,
  });
}
function attempt(job: number, delivery: number, who?: object, repair?: object, node = "local") {
  store.insert("delivery_attempts", {
    delivery_id: "d" + delivery, rev: 1, attempt_id: "a" + job, node_id: node, job_ref: "J" + job,
    state: "blocked", created_at: job, updated_at: job, receipt_json: who && JSON.stringify(who),
    repair_json: repair && JSON.stringify({ author: repair, reason: "补做" }),
  });
}
const previous = (job: number, agent = "codex") => issueContinuation(core, "J" + job, issue.id, target, agent);

test("当前成功回执优先，已验收待放行可续原作者，明确换代理保留原流程", () => {
  delivery(2, {}, "accepted");
  attempt(1, 2, author);
  attempt(2, 2, author, resume);
  expect(previous(2)).toEqual({ ...author, jobRef: "J2", requireSession: true });
  expect(previous(2, "@Codex")).toEqual(previous(2));
  expect(previous(2, "@Codex@本机")).toEqual(previous(2));
  expect(previous(2, "claude")).toBeUndefined();
});

test("补做启动前失败，沿已核验的旧尝试找回有执行器底账的作者任务", () => {
  delivery(2);
  attempt(1, 2, author);
  attempt(2, 2, { ok: false, agent: "codex" }, resume);
  expect(previous(2)).toEqual({ ...resume, requireSession: true });
});

test("旧补做记录没有指针也能从相同交付、修订和节点的最近回执恢复", () => {
  delivery(3);
  attempt(1, 3, author);
  attempt(2, 3, author);
  attempt(3, 3);
  expect(previous(3)).toEqual({ ...author, jobRef: "J2", requireSession: true });
});

test("再排队失败时核实原请求 resume 所指的作者，可定位到旧交付的早期尝试", () => {
  delivery(2);
  attempt(1, 2, author);
  attempt(2, 2, undefined, resume);
  delivery(3, { resume }, "failed");
  attempt(3, 3);
  expect(previous(3)).toEqual({ ...resume, requireSession: true });
});

test("作者回执与修复指针矛盾、用错节点或有绑定但没有可核实历史，均不能另开会话", () => {
  delivery(2);
  attempt(1, 2, author);
  attempt(2, 2, { ...author, thread: "another" }, resume);
  expect(() => previous(2)).toThrow();
  delivery(3, { resume: { ...resume, thread: "another" } });
  attempt(3, 3);
  expect(() => previous(3)).toThrow();
  delivery(4);
  attempt(4, 4, author, undefined, "remote");
  expect(() => previous(4)).toThrow();
  delivery(5, { reviewLine: { reviewId: "review", series: "series" } });
  attempt(5, 5);
  expect(() => previous(5)).toThrow();
  delivery(6, { resume: { ...resume, jobRef: "J7" } });
  attempt(6, 6);
  expect(() => previous(6)).toThrow();
});

for (const wrong of [{ issue: { id: 47, rev: 2 } }, { issue: { id: 46, rev: 1 } }, { target: { ...target, cwd: "~/wrong" } }])
  test("不靠相同代理、标题或者项目串到另一张单或旧修订 " + JSON.stringify(wrong), () => {
    delivery(1, wrong);
    attempt(1, 1, author);
    delivery(2, { resume });
    attempt(2, 2);
    expect(() => previous(2)).toThrow();
  });

test("首派尚未创建作者会话允许重试，活动任务和未完成交付不重复启动", () => {
  delivery(1, {}, "failed");
  attempt(1, 1);
  expect(previous(1)).toBeUndefined();
  delivery(2, {}, "editing");
  attempt(2, 2, author);
  expect(() => previous(2)).toThrow();
  delivery(3);
  attempt(3, 3, author);
  expect(() => issueContinuation({ store, effects: { activeFor: () => [{}] } } as unknown as Core, "J3", issue.id, target, "codex")).toThrow();
});
