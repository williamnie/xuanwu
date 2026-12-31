import type { Database } from "bun:sqlite";
import { execFileSync } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { realpathSync } from "node:fs";
import { resolve } from "node:path";
import { Type } from "typebox";
import type { Action, Host } from "../../package.ts";
import { Refused } from "../../turn.ts";
import { gitEnv, gitPrefix } from "../node/inspectTarget.ts";
import type { Book, Issue } from "./book.ts";
import type { ContractDesk, Handoff } from "./diagnosis.ts";

type Place = { machine: string; project: string };
type Acceptance = Handoff & { owner?: string; baseline?: string; evidence?: string };
type Mapping = { issue: number; source: string; integrated: string; replacement?: string };
type Manifest = { batch: string; basis: string; base: string; head: string; mapping: Mapping[]; checks: string;
  transfer: boolean; merge: boolean; release: boolean };
const oid = (value: unknown): value is string => typeof value === "string" && /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/.test(value);
const label = (value: unknown): value is string => typeof value === "string" && !!value.trim() && value.length <= 500;

/** 只读本机已经收到的对象。禁止懒获取、替换对象和外部协议，不代替集成者执行任何 Git 写入。 */
function verify(dir: string, record: Manifest) {
  const deadline = Date.now() + 1800;
  const git = (...args: string[]) => execFileSync("git", [...gitPrefix, ...args], { cwd: dir, env: gitEnv,
    encoding: "utf8", stdio: ["ignore", "pipe", "pipe"], timeout: Math.max(1, deadline - Date.now()), maxBuffer: 8192 }).trim();
  try {
    if (realpathSync(git("rev-parse", "--show-toplevel")) !== realpathSync(dir) || git("rev-parse", "--verify", "HEAD") !== record.head)
      throw new Refused("集成目录或当前版本已变，未放行");
    for (const m of record.mapping) {
      git("merge-base", "--is-ancestor", record.base, m.source);
      if (m.integrated !== m.source) git("merge-base", "--is-ancestor", record.base, m.integrated);
      git("merge-base", "--is-ancestor", m.integrated, record.head);
    }
  } catch (error) {
    if (error instanceof Refused) throw error;
    throw new Refused("集成对象缺失、祖先不符或本机仓库暂时无法核实，未放行");
  }
}

/** 本机看板的交接簿。外部录单、模型正文、普通完成备注都不能写入这些记录。 */
export class Integrations implements ContractDesk {
  constructor(private db: Database, private book: Book) {
    db.run("create table if not exists issue_handoffs (key text primary key, body text not null)");
  }
  private read<T>(key: string) {
    const row = this.db.query("select body from issue_handoffs where key=?").get(key) as { body: string } | null;
    if (row) return JSON.parse(row.body) as T;
  }
  private save(key: string, data: unknown) {
    this.db.run("insert into issue_handoffs(key,body) values (?,?) on conflict(key) do update set body=excluded.body", [key, JSON.stringify(data)]);
  }
  receive(data: Handoff) {
    this.db.run("insert or ignore into issue_handoffs(key,body) values (?,?)", [data.key, JSON.stringify(data)]);
    const one = this.read<Acceptance>(data.key)!;
    if (one.owner) return { key: data.key, owner: one.owner };
  }
  resolution(key: string) {
    const one = this.read<Acceptance>(key);
    if (one?.owner && one.baseline && one.evidence) return { key, owner: one.owner, baseline: one.baseline, evidence: one.evidence };
  }
  contract(one: Issue, host: Host) {
    const view = one.job && host.changeJob(one.job);
    if (!view || view.phase !== "blocked" || one.status !== "needs_user" || view.deliveryId !== one.deliveryId ||
      view.issue?.id !== one.id || view.issue.rev !== one.rev || view.issue.act !== one.act) throw new Refused("没有本版的接口交接");
    const row = this.read<Acceptance>("contract:" + view.attemptId);
    if (!row || row.issue !== one.id || row.rev !== one.rev || row.oid !== view.candidate?.head) throw new Refused("请先核对本次接口缺口");
    return row;
  }
  private updateContract(one: Issue, host: Host, input: Record<string, unknown>) {
    const current = this.contract(one, host), { owner, key, baseline, evidence } = input;
    if (key !== current.key || !label(owner) || current.owner && owner !== current.owner || current.baseline)
      throw new Refused("本版的交接号、接手人或处理状态已经变化");
    if (baseline !== undefined || evidence !== undefined) {
      if (!current.owner || !oid(baseline) || !label(evidence)) throw new Refused("要由已认领的集成者交回完整基线和修订证据");
      this.save(key, { ...current, baseline, evidence });
    } else this.save(key, { ...current, owner });
    this.book.log(one.id, "主人", baseline ? `${owner} 已交回接口修订，待原作者复验 ${baseline}` : `接口缺口由${owner}认领`);
  }
  snapshot(one: Issue, host: Host, at: Place) {
    const sources = one.after.map(id => {
      const dep = this.book.get(id), view = dep.job ? host.changeJob(dep.job) : undefined;
      const source = view?.candidate?.head;
      const accepted = !!(dep.status === "done" && dep.rev === dep.nodded && view && view.phase === "delivered" &&
        dep.deliveryId === view.deliveryId && dep.deliveryVersion === view.version && dep.job === view.jobRef &&
        view.issue?.id === id && view.issue.rev === dep.rev && view.issue.act === dep.act && oid(source) &&
        view.candidate?.commits?.some(c => c.oid === source) && !view.candidate.mixed?.length &&
        (view.verdict?.items.length && view.verdict.items.every(i => i.verdict === "pass") ||
          view.verdict?.audit && view.verdict.reviewDecision?.action === "accept"));
      return { issue: id, rev: dep.rev, job: dep.job, machine: dep.machine, project: dep.project, act: dep.act,
        delivery: dep.deliveryId, version: dep.deliveryVersion, source, accepted };
    });
    const target = { issue: one.id, rev: one.rev, act: one.act, ...at };
    const epoch = this.read<string>("epoch:" + one.id);
    const basis = createHash("sha256").update(JSON.stringify([target, sources, epoch])).digest("hex");
    const stored = this.read<Manifest>("integration:" + one.id);
    return { target, sources, basis, record: stored?.basis === basis ? stored : undefined };
  }
  private check(one: Issue, host: Host, at: Place, root: string | undefined, record: Manifest) {
    const { sources, basis } = this.snapshot(one, host, at);
    if (one.status !== "queued" || !one.act || one.rev !== one.nodded || record.basis !== basis ||
      !sources.some(s => s.machine !== at.machine)) throw new Refused("本批任务、审批或前置成果已变，核对后再放行");
    if (!root || !label(record.batch) || !label(record.checks) || !oid(record.base) || !oid(record.head) ||
        record.transfer !== true || record.merge !== true || typeof record.release !== "boolean")
      throw new Refused("缺少本机集成版本、基线、组合验收、传输或合并授权");
    if (!Array.isArray(record.mapping) || record.mapping.length !== sources.length || sources.some(s => {
      const m = record.mapping.find(item => item?.issue === s.issue);
      return !s.accepted || !m || m.source !== s.source || !oid(m.integrated) || m.source !== m.integrated && !label(m.replacement);
    })) throw new Refused("缺少对应的验收、归属、合入记录或替代实现依据");
    verify(root, record);
  }
  blocked(one: Issue, host: Host, at: Place, root?: string) {
    if (!one.after.some(id => this.book.get(id).machine !== at.machine)) return;
    const record = this.read<Manifest>("integration:" + one.id);
    if (!record) {
      const message = "跨机成果需要核实集成版本和放行，尚未启动接线";
      if (one.waiting !== message) host.tell(`Issue #${one.id} ${message}。先核实材料和权限，不能重派已完成的任务。`,
        "integration-check:" + this.snapshot(one, host, at).basis);
      return message;
    }
    if (!record.release) return record.basis === this.snapshot(one, host, at).basis ? "集成记录已核实，等待主人放行" : "前置成果已经变化，等待重新核实集成版本";
    this.check(one, host, at, root, record);
  }
  action(host: () => Host, spot: (one: Issue) => Place, root: (at: Place) => string | undefined, pump: () => void): Action {
    return { name: "accept_issue_handoff", level: "change", waits: true, repeats: true, ownerNowOnly: true, offered: () => false,
      description: "主人核对本次交接", params: Type.Object({}), preview: args => `核对 Issue #${args.issue} 的交接`,
      run: async (args, act) => {
        try {
          const one = this.book.get(args.issue), at = spot(one);
          if (args.act === "contract") {
            this.book.tx(() => this.updateContract(one, host(), args));
            if (args.baseline) host().contractUpdated?.(one.id);
          } else if (args.act === "integration") {
            if (args.revoke === true) {
              if (one.status !== "queued" || this.snapshot(one, host(), at).basis !== args.basis)
                throw new Refused("任务已经变化，不能撤销其他版本的放行");
              this.book.tx(() => {
                this.save("epoch:" + one.id, randomUUID());
                this.db.run("delete from issue_handoffs where key=?", ["integration:" + one.id]);
                this.book.log(one.id, "主人", "已撤销集成放行");
              });
            } else {
              this.check(one, host(), at, root(at), args);
              this.book.tx(() => {
                this.save("epoch:" + one.id, randomUUID());
                this.save("integration:" + one.id, { ...args, act, basis: this.snapshot(one, host(), at).basis });
                this.book.log(one.id, "主人", `核实集成版本 ${args.head}，${args.release ? "确认放行" : "暂不放行"}`);
              });
            }
            pump();
          } else throw new Refused("未知的交接操作");
          return { ok: true, silent: true, text: "交接已登记" };
        } catch (error) {
          if (error instanceof Refused) return { ok: false, text: error.message };
          throw error;
        }
      },
    };
  }
}

export function integrationRoot(here: string, home: (machine: string) => string | undefined, at: Place) {
  if (at.machine !== here) return;
  if (at.project.startsWith("/")) return at.project;
  const dir = home(here);
  if (dir && /^~(?:\/|$)/.test(at.project)) return resolve(dir, at.project.slice(2));
}
