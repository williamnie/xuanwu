import { Database, type SQLQueryBindings } from "bun:sqlite";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { redactSensitiveText } from "../../../util/redact.ts";
import { Refused } from "../../turn.ts";
import { ONLY_CODEX, type Speed, speedOf, speedy } from "../code.ts";
import { type Repo, shorten } from "./repos.ts";
import type { ReleaseProfile } from "../delivery/effectTypes.ts";
import { checkedReleaseProfile, type ReleaseProfileInput } from "./releaseProfile.ts";

/** 名片上的几栏。每一栏就是一段字，写成什么样都行。 */
export const CARD = { about: "做什么的", envs: "环境和网址", deploy: "怎么上线", people: "谁负责什么", notes: "要留意的", aliases: "别名" } as const;
export type Field = keyof typeof CARD;
export const FIELDS = Object.keys(CARD) as Field[];
/** 一栏。from 是从哪看来的；hint 是主人写过以后，玄武想改成的；no 是主人说过不要的。 */
export interface Entry { text: string; by: "主人" | "玄武"; from: string; at: number; hint?: { text: string; from: string; at: number }; no?: string }
export type ProjectCard = Partial<Record<Field, Entry>>;
export interface Place { machine: string; path: string; used: number }
export interface Project {
  id: number; name: string; /** git 的远程地址，没有就是空的。 */ remote: string | null; card: ProjectCard; aliases: string[];
  /** 主人定的：派给谁、什么模型、想多深、要不要 fast。 */ agent: string | null; model: string | null; effort: string | null; speed: Speed | null;
  /** 主人定的默认在哪做。 */ place: { machine: string; path: string } | null;
  hidden: boolean; used: number; places: Place[];
}
/** 主人能改的。写 null 是去掉。 */
export interface Settings extends Partial<Record<Field, string>> { new_name?: string; machine?: string | null; folder?: string; agent?: string | null; model?: string | null; effort?: string | null; speed?: string | null; hidden?: boolean }
export interface Usual { agent?: string; model?: string; effort?: string; speed?: Speed }

const TEXT = 2000;
const NAME = /^[\p{L}\p{N}_.-]{1,40}$/u;
const same = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();
const split = (text = "") => [...new Set(text.split(/[、,，;；\n]/).map(one => one.trim().replace(/^@/, "")).filter(Boolean))].slice(0, 20);
const clean = (text: string) => redactSensitiveText(text.trim()).slice(0, TEXT);

/** 主人的项目：在哪几台电脑的哪个目录、默认怎么干、名片。只管存和对得上，谁能改归工具和页面。 */
export class Projects {
  private readonly db: Database;
  private looked = -Infinity;
  constructor(dir: string, private readonly o: { now(): number; /** 玄武自己这台叫什么。 */ here: string; /** 不能拿来当名字的，例如 AI 的编号。 */ reserved(): string[]; /** 现在就扫一遍有哪些仓库。平时半小时一次，说到不认识的才临时叫。 */ look?(): void }) {
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    this.db = new Database(join(dir, "projects.db"), { create: true });
    this.db.run("pragma journal_mode=wal");
    this.db.run(`create table if not exists projects (id integer primary key autoincrement, name text not null, remote text, card text not null default '{}',
      agent text, model text, effort text, machine text, folder text, hidden integer not null default 0, moved integer, drafted integer, created_at integer not null)`);
    if (!this.db.query("select 1 from pragma_table_info('projects') where name='speed'").get()) this.db.run("alter table projects add column speed text");
    this.db.run("create table if not exists places (machine text not null, path text not null, project integer not null, used integer not null, off integer not null default 0, primary key (machine, path))");
    // 手动选择的普通目录也要复查，旧记录仍按 Git 仓库处理。
    if (!this.db.query("select 1 from pragma_table_info('places') where name='manual'").get())
      this.db.run("alter table places add column manual integer not null default 0");
    this.db.run(`create table if not exists release_profiles (
      project_id integer not null, ref text not null, target_key text not null, environment text not null,
      revision integer not null, spec text not null, confirmed_by text not null, confirmed_at integer not null,
      risk_at integer, risk_by text, primary key (project_id, ref, target_key, environment)
    )`);
  }

  // —— 找 ——

  private rows(sql: string, ...values: SQLQueryBindings[]): Project[] {
    return this.db.query(`select * from projects where moved is null and ${sql}`).all(...values).map(raw => {
      const row = raw as Record<string, any>, card = JSON.parse(row.card) as ProjectCard;
      const places = this.db.query("select machine, path, used from places where project=? and off=0 order by used desc, machine, path").all(row.id) as Place[];
      return { id: row.id, name: row.name, remote: row.remote, card, aliases: split(card.aliases?.text), agent: row.agent, model: row.model, effort: row.effort, speed: row.speed, place: row.machine ? { machine: row.machine, path: row.folder } : null, hidden: !!row.hidden, used: places[0]?.used ?? 0, places };
    }).sort((a, b) => b.used - a.used || a.id - b.id);
  }
  /** 连隐藏的一起，最近用过的在前。 */
  all(): Project[] { return this.rows("1"); }
  list(): Project[] { return this.rows("hidden=0"); }
  /** 并到别的项目里去了的，顺着找过去。 */
  get(id: number): Project {
    const row = this.db.query("select moved from projects where id=?").get(id) as { moved: number | null } | null;
    if (row?.moved) return this.get(row.moved);
    const [one] = this.rows("id=?", id);
    if (!one) throw new Refused("没有这个项目");
    return one;
  }
  /** 直接绑定和历次合并前的绑定都指向现在这个项目。 */
  bindings(id: number): number[] {
    const root = this.get(id).id;
    const rows = this.db.query(`with recursive ids(id) as (
      select ? union select projects.id from projects join ids on moved=ids.id
    ) select id from ids`).all(root) as Array<{ id: number }>;
    return rows.map(row => row.id);
  }
  /** 按名字、别名找。 */
  find(text: string): Project | undefined {
    const word = text.trim().replace(/^@/, ""), all = this.all();
    const named = all.find(one => same(one.name, word));
    if (named || !word) return named;
    const hits = all.filter(one => one.aliases.some(alias => same(alias, word)));
    if (hits.length > 1) throw new Refused(`“${word}”对得上好几个项目：${hits.map(one => one.name).join("、")}。写清楚是哪个`);
    return hits[0];
  }
  need(ref: string | number): Project {
    let one = typeof ref === "number" ? this.get(ref) : this.find(ref);
    if (!one && typeof ref === "string" && this.o.look && this.o.now() - this.looked >= 20_000) { this.looked = this.o.now(); this.o.look(); one = this.find(ref); }
    if (one) return one;
    throw new Refused(`没有叫“${ref}”的项目。${this.list().length ? `有：${this.list().slice(0, 20).map(row => row.name).join("、")}。` : ""}没登记的写目录，从 ~ 或 / 开头`);
  }
  /** 那台电脑的这个目录是哪个项目的。exact 是只认仓库最外层。 */
  at(machine: string, path: string, exact = false): Project | undefined {
    const rows = this.db.query("select path, project from places where machine=? and off=0").all(machine) as Array<{ path: string; project: number }>;
    const hit = rows.filter(row => row.path === path || (!exact && path.startsWith(`${row.path}/`))).sort((a, b) => b.path.length - a.path.length)[0];
    return hit && this.get(hit.project);
  }

  releaseProfiles(id: number, ref?: string): ReleaseProfile[] {
    const rows = (ref === undefined ? this.db.query("select * from release_profiles where project_id=?").all(id)
      : this.db.query("select * from release_profiles where project_id=? and ref=?").all(id, ref)) as Array<{ revision: number; spec: string; risk_at: number | null }>;
    return rows.map(row => ({ ...JSON.parse(row.spec) as ReleaseProfileInput, projectId: id, revision: row.revision, riskAcknowledged: row.risk_at !== null }));
  }

  setReleaseProfile(id: number, input: unknown, confirmedBy: string): ReleaseProfile {
    const project = this.get(id), spec = checkedReleaseProfile(input);
    const row = this.db.query(`insert into release_profiles (project_id,ref,target_key,environment,revision,spec,confirmed_by,confirmed_at)
      values (?,?,?,?,1,?,?,?) on conflict(project_id,ref,target_key,environment) do update
      set revision=revision+1,spec=excluded.spec,confirmed_by=excluded.confirmed_by,confirmed_at=excluded.confirmed_at,risk_at=null,risk_by=null
      returning revision`).get(project.id, spec.ref, spec.targetKey, spec.environment ?? "", JSON.stringify(spec), confirmedBy, this.o.now()) as { revision: number };
    return { ...spec, projectId: project.id, revision: row.revision, riskAcknowledged: false };
  }

  acknowledgeReleaseRisk(profile: Pick<ReleaseProfile, "projectId" | "ref" | "targetKey" | "environment" | "revision">, device: string): boolean {
    return this.db.run("update release_profiles set risk_at=?,risk_by=? where project_id=? and ref=? and target_key=? and environment=? and revision=?",
      [this.o.now(), device, profile.projectId, profile.ref, profile.targetKey, profile.environment ?? "", profile.revision]).changes === 1;
  }

  // —— 在哪做、怎么做 ——

  /** 项目名换成哪台电脑的哪个目录。没写哪台就看默认；定不下来的说清楚，不猜。 */
  place(ref: string | number, machine?: string): { machine: string; project: string } {
    const one = this.need(ref), on = (name: string) => one.places.filter(row => row.machine === name), at = (row: { machine: string; path: string }) => ({ machine: row.machine, project: row.path });
    const spots = one.places.map(row => `${row.machine} 的 ${row.path}`).join("、"), { place } = one;
    if (!one.places.length) throw new Refused(`${one.name} 现在没有能用的目录，可能删了或者挪走了。知道在哪就写目录`);
    const kept = place && one.places.find(row => row.machine === place.machine && row.path === place.path);
    if (machine) {
      const here = on(machine);
      if (!here.length) throw new Refused(`${machine} 上没有 ${one.name}，它在 ${spots}`);
      if (here.length === 1) return at(here[0]);
      if (kept?.machine === machine) return at(kept);
      throw new Refused(`${machine} 上有好几份 ${one.name}：${here.map(row => row.path).join("、")}。写清楚是哪个目录`);
    }
    if (kept) return at(kept);
    if (place) throw new Refused(`${one.name} 默认在 ${place.machine} 的 ${place.path} 做，那个目录不在了。现在有的是 ${spots}。先重新定一个默认的`);
    if (one.places.length === 1) return at(one.places[0]);
    throw new Refused(`${one.name} 有好几份：${spots}，还没定默认在哪做。先定下来（主人说一声就用 set_project 记住，或者他自己在“项目”页上选），以后就不用再问`);
  }
  /** 主人给这个目录的项目定的做法，和要附在交代单后面的名片。 */
  how(machine: string, path: string): (Usual & { name: string; card: string }) | undefined {
    const one = this.at(machine, path);
    if (!one) return undefined;
    // 谁负责什么是人的事，做的人用不着。
    const rows = (["about", "envs", "deploy", "notes"] as const).flatMap(key => { const entry = one.card[key]; return entry?.text ? [`${CARD[key]}${entry.by === "主人" ? "" : `（玄武记的，来自：${entry.from}）`}：${entry.text}`] : []; });
    return { name: one.name, agent: one.agent ?? undefined, model: one.model ?? undefined, effort: one.effort ?? undefined, speed: one.speed ?? undefined, card: rows.length ? `项目 ${one.name} 的名片，只是参考，跟仓库里写的对不上就以仓库为准；这上面写了怎么上线，不等于准你上线：\n${rows.join("\n")}` : "" };
  }

  /** 手动添加只写入已核实的目录。名字冲突不得留下半个项目，也不改已有项目的默认位置。 */
  register(machine: string, repo: Pick<Repo, "path" | "remote">, name: string, defaults: Pick<Settings, "agent" | "model" | "effort" | "speed" | "about" | "aliases"> & { makeDefault?: boolean } = {}): Project {
    return this.db.transaction(() => {
      const { path, remote } = repo;
      const old = this.db.query("select project, off from places where machine=? and path=?").get(machine, path) as { project: number; off: number } | null;
      const existing = old ? this.get(old.project) : remote ? this.rows("remote=?", remote)[0] : undefined;
      if (existing?.hidden) throw new Refused("项目已隐藏，请在项目列表显示隐藏项目后恢复");
      if (old && !old.off) throw new Refused("这个目录已经登记过了");
      if (old && existing?.remote !== remote) throw new Refused("这个目录的仓库已经变了，请核对目录");
      if (existing && Object.keys(defaults).length) throw new Refused("这是已有项目，请清空新项目配置后添加目录，再到项目里修改默认值");
      if (existing && name && !same(existing.name, name)) throw new Refused("这个仓库已有项目，留空名字可以把目录加到原项目");
      if (name && !NAME.test(name)) throw new Refused("项目名限 40 个字，只能用文字、数字、点、横线和下划线");
      if (name && this.taken(name, existing?.id)) throw new Refused("名字已被项目、别名或助手占用，请换一个");
      const project = existing ?? this.add(path, remote);
      this.db.query(`insert into places(machine,path,project,used,manual) values(?,?,?,?,1)
        on conflict(machine,path) do update set off=0,manual=1,used=excluded.used`).run(machine, path, project.id, this.o.now());
      const { makeDefault, ...settings } = defaults;
      return existing ? this.get(project.id) : this.set(project.id, { ...settings, ...(name && { new_name: name }), ...(makeDefault && { machine, folder: path }) });
    }).immediate();
  }

  // —— 自动登记 ——

  /** 那台登记过的目录，请它顺便看看还在不在。 */
  folders(machine: string): string[] { return (this.db.query("select path from places where machine=?").all(machine) as Array<{ path: string }>).map(row => row.path); }
  manualFolders(machine: string): string[] {
    return (this.db.query("select path from places where machine=? and manual=1 and off=0").all(machine) as { path: string }[]).map(row => row.path);
  }
  /** 一台电脑报来的。asked 是问过它还在不在的，没答的就是没了。返回有没有变。 */
  report(machine: string, home: string, repos: Repo[], asked: string[], checked: string[] = []): boolean {
    const before = this.stamp();
    this.db.transaction(() => {
      const now = repos.map(repo => ({ ...repo, path: shorten(repo.path, home) }));
      for (const path of asked) if (!now.some(repo => repo.path === path)) this.db.query("delete from places where machine=? and path=? and (manual=0 or ?=1)").run(machine, path, Number(checked.includes(path)));
      for (const { path, remote, usedAt } of now) {
        const had = this.db.query("select project, used from places where machine=? and path=?").get(machine, path) as { project: number; used: number } | null;
        const project = this.owner(had ? this.get(had.project) : undefined, path, remote);
        if (had) this.db.query("update places set project=?, used=max(used,?) where machine=? and path=?").run(project, usedAt, machine, path);
        else this.db.query("insert into places (machine, path, project, used) values (?,?,?,?)").run(machine, path, project, usedAt);
      }
    })();
    return this.stamp() !== before;
  }
  private stamp(): string { return JSON.stringify([this.db.query("select id, name, remote, moved from projects").all(), this.db.query("select machine, path, project, off from places order by machine, path").all()]); }
  /** 这个仓库算哪个项目的。远程地址一样的是同一个；没有的，这台的这个目录自己算一个。 */
  private owner(had: Project | undefined, path: string, remote: string | null): number {
    const twin = remote ? this.rows("remote=?", remote)[0] : undefined;
    if (!had) return (twin ?? this.add(path, remote)).id;
    if (!remote || had.remote === remote) return had.id;
    // 原来没有地址，现在有了：跟同一个地址的并到一起。
    if (twin) { if (!had.remote) this.merge(had, twin); return twin.id; }
    if (had.remote && had.places.length > 1) return this.add(path, remote).id;
    this.db.query("update projects set remote=? where id=?").run(remote, had.id);
    return had.id;
  }
  private add(path: string, remote: string | null): Project {
    const parts = (remote ?? path).split("/").map(part => part.replace(/[^\p{L}\p{N}_.-]+/gu, "-").replace(/^[-.]+|-+$/g, "")).filter(Boolean), own = parts.at(-1) ?? "项目";
    const free = (name: string) => !this.taken(name);
    const names = [own, ...(parts.length > 1 ? [`${parts.at(-2)}-${own}`] : [])].map(name => name.slice(0, 40));
    let name = names.find(free);
    for (let n = 2; !name; n++) if (free(`${own.slice(0, 36)}-${n}`)) name = `${own.slice(0, 36)}-${n}`;
    return this.get(Number(this.db.query("insert into projects (name, remote, created_at) values (?,?,?)").run(name, remote, this.o.now()).lastInsertRowid));
  }
  private taken(name: string, but?: number): boolean {
    return this.o.reserved().some(one => same(one, name)) || this.all().some(one => one.id !== but && [one.name, ...one.aliases].some(word => same(word, name)));
  }
  /** 名片和设置：留下的那个没写的，用并过来的补上。 */
  private merge(from: Project, to: Project): void {
    const set = (key: string, value: SQLQueryBindings) => this.db.query(`update projects set ${key}=? where id=?`).run(value, to.id);
    set("card", JSON.stringify({ ...from.card, ...to.card }));
    if (!to.agent && from.agent) { set("agent", from.agent); set("model", from.model); set("effort", from.effort); set("speed", from.speed); }
    if (!to.place && from.place) { set("machine", from.place.machine); set("folder", from.place.path); }
    this.db.query("update places set project=? where project=?").run(to.id, from.id);
    this.db.query("update projects set moved=? where id=?").run(to.id, from.id);
  }

  // —— 改 ——

  /** 主人改的。写错了就一样都不改。 */
  set(id: number, change: Settings, from = "主人说的"): Project {
    return this.db.transaction(() => {
      const one = this.get(id), put = (key: string, value: SQLQueryBindings) => this.db.query(`update projects set ${key}=? where id=?`).run(value, one.id);
      if (change.new_name !== undefined && change.new_name !== one.name) {
        const name = change.new_name.trim();
        if (!NAME.test(name)) throw new Refused("名字只能用文字、数字、- _ .，40 个字以内，不能有空格");
        if (this.taken(name, one.id)) throw new Refused(`“${name}”已经有项目或者 AI 占了`);
        put("name", name);
      }
      if (change.machine === null) { put("machine", null); put("folder", null); } else if (change.machine !== undefined || change.folder !== undefined) {
        const machine = change.machine ?? one.place?.machine ?? "", here = one.places.filter(row => row.machine === machine);
        const spot = change.folder === undefined ? here.length === 1 ? here[0] : undefined : here.find(row => row.path === change.folder!.trim().replace(/(.)\/+$/, "$1"));
        if (!spot) throw new Refused(here.length ? `${machine} 上有这几份：${here.map(row => row.path).join("、")}，写清楚默认用哪个（folder）` : `${machine || "没写哪台电脑，"}${machine ? " 上" : ""}没有 ${one.name}，它在 ${one.places.map(row => `${row.machine} 的 ${row.path}`).join("、") || "哪都没有"}`);
        put("machine", spot.machine); put("folder", spot.path);
      }
      if (change.agent !== undefined && change.agent !== one.agent) { put("agent", change.agent); put("model", null); put("effort", null); put("speed", null); }
      const agent = change.agent === undefined ? one.agent : change.agent;
      for (const key of ["model", "effort"] as const) if (change[key] !== undefined) {
        if (change[key] && !agent) throw new Refused("模型是跟着 AI 走的，要先定用谁（agent）");
        put(key, change[key]?.trim() || null);
      }
      if (change.speed !== undefined) {
        if (change.speed && !agent) throw new Refused("速度是跟着 AI 走的，要先定用谁（agent）");
        const speed = change.speed ? speedOf(change.speed) : null;
        if (speed && !speedy(agent)) throw new Refused(ONLY_CODEX);
        put("speed", speed);
      }
      if (change.hidden !== undefined) put("hidden", change.hidden ? 1 : 0);
      const card = { ...one.card };
      for (const key of FIELDS) if (change[key] !== undefined) card[key] = { text: clean(change[key]!), by: "主人", from, at: this.o.now() };
      put("card", JSON.stringify(card));
      return this.get(one.id);
    })();
  }
  /** 玄武自己记的。主人写过的那一栏只留成建议。返回哪几栏成了建议。 */
  draft(id: number, rows: Partial<Record<Field, string>>, from: string): Field[] {
    const one = this.get(id), card = { ...one.card }, hints: Field[] = [];
    for (const key of FIELDS) {
      const text = rows[key] === undefined ? undefined : clean(rows[key]!), old = card[key];
      if (text === undefined || old?.text === text) continue;
      if (old?.by !== "主人") { card[key] = { text, by: "玄武", from, at: this.o.now() }; continue; }
      hints.push(key);
      if (old.no !== text) card[key] = { ...old, hint: { text, from, at: this.o.now() } };
    }
    this.db.query("update projects set card=? where id=?").run(JSON.stringify(card), one.id);
    return hints;
  }
  /** 主人对一条建议点了头，或者不要。 */
  hint(id: number, field: Field, take: boolean): void {
    const one = this.get(id), { hint, ...entry } = one.card[field] ?? {} as Entry;
    if (!hint) throw new Refused("这条建议已经不在了");
    this.db.query("update projects set card=? where id=?").run(JSON.stringify({ ...one.card, [field]: take ? { text: hint.text, by: "主人", from: hint.from, at: this.o.now() } : { ...entry, no: hint.text } }), one.id);
  }
  /** 这份目录不用了。它还在，所以记着别再登记回来。 */
  drop(id: number, machine: string, path: string): void { this.db.query("update places set off=1 where project=? and machine=? and path=?").run(this.get(id).id, machine, path); }

  // —— 请玄武起草 ——

  /** 名片空着、没请过、最近在用的，先来最近的那个。 */
  blank(since: number): Project | undefined { const asked = new Set((this.db.query("select id from projects where drafted is not null").all() as Array<{ id: number }>).map(row => row.id)); return this.list().find(one => one.used >= since && one.places.length && !asked.has(one.id) && !FIELDS.some(key => one.card[key]?.text)); }
  drafted(id: number): void { this.db.query("update projects set drafted=? where id=?").run(this.o.now(), id); }
  /** 这个时间以后请过几次、最近一次是什么时候。 */
  asked(since: number): { count: number; last: number } { const row = this.db.query("select count(*) n, max(drafted) at from projects where drafted>=?").get(since) as { n: number; at: number | null }; return { count: row.n, last: row.at ?? 0 }; }
  close(): void { this.db.close(); }
}
