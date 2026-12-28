import { chinese, fixed } from "../../words.ts";
import { Type } from "typebox";
import { normalize } from "node:path";
import type { Repo } from "./repos.ts";
import { DAY, MINUTE, stamp } from "../../clock.ts";
import type { Host, Package } from "../../package.ts";
import { Refused } from "../../turn.ts";
import { ONLY_CODEX, speedOf, speedy } from "../code.ts";
import { CARD, type Field, FIELDS, type Project, type ProjectCard, type Projects, type Settings } from "./book.ts";
import type { RemoteTarget } from "../node/remoteFacts.ts";
import type { ReleaseProfile } from "../delivery/effectTypes.ts";
import { checkedReleaseProfile } from "./releaseProfile.ts";

export type { Field, Project, ProjectCard } from "./book.ts";

export interface ProjectsOptions {
  book: Projects; now(): number;
  /** 能干活的电脑，玄武自己这台在最前。 */
  machines(): Array<{ name: string; online: boolean }>;
  /** 能派的代码 AI。models 是 false 的，模型要在它自己那里定。 */
  agents(): Array<{ id: string; name: string; models?: boolean }>;
  /** 一台电脑同时最多几个代码活。 */
  most(machine: string): number; setMost(machine: string, count: number): void;
  /** 去看看各台电脑上有哪些仓库。 */
  survey?(): void;
  /** 真用时由选中的电脑核实，试用只保存虚拟目录。 */
  checkFolder?(machine: string, folder: string): Promise<Repo | undefined>;
  releaseTarget?(id: number, remote: string): Promise<RemoteTarget>;
  releaseRisk?(profile: ReleaseProfile, project: string): void;
}
export interface ProjectRow extends Pick<Project, "id" | "name" | "remote" | "aliases" | "agent" | "model" | "effort" | "speed" | "place" | "places" | "hidden" | "used"> { about: string; /** 有几条建议等主人看。 */ hints: number; /** 名片最后一次改是什么时候，页面靠它知道要重新拿。 */ noted: number }
export interface ProjectsView { projects: ProjectRow[]; machines: Array<{ name: string; online: boolean; most: number }>; agents: Array<{ id: string; name: string; models: boolean }> }
export interface ProjectDetail { card: ProjectCard; releaseProfiles?: ReleaseProfile[] }

/** 隔多久扫一遍有哪些仓库。说到不认识的会当场扫，不用等。 */
const LOOK = 30 * MINUTE;
/** 起草隔多久一个，一天几个，多久没用过的不管。 */
const GAP = 30 * MINUTE, DAILY = 3, LIVE = 3 * DAY;
const SHOW = 7;
export const MOST_RANGE = [1, 8] as const;
const clip = (text: string, max: number) => { const flat = text.replace(/\s+/g, " ").trim(); return flat.length > max ? `${flat.slice(0, max)}…` : flat; };

/** 项目：自动登记，写名字就能派活，默认在哪做、用谁做由主人定，名片玄武起草。见 projects.md。 */
export function projectsPackage(o: ProjectsOptions): Package {
  const { book } = o;
  let host: Host | undefined, nextLook = 0;

  const nameOf = (agent: string) => o.agents().find(one => one.id === agent)?.name ?? agent;
  const whereOf = (one: Project) => one.place ? `默认 ${one.place.machine}` : [...new Set(one.places.map(row => row.machine))].join("、") || "没有能用的目录";
  /** 好几份，主人还没说平时在哪做。 */
  const unset = (one: Project) => one.places.length > 1 && !one.place;
  const howOf = (one: Project) => one.agent ? [nameOf(one.agent), one.model, one.effort, one.speed].filter(Boolean).join(" ") : "";
  const line = (one: Project) => [`${one.name}${one.aliases.length ? `（也叫 ${one.aliases.join("、")}）` : ""}`, `${whereOf(one)}${unset(one) ? " 都有，没定默认" : ""}`, one.agent ? `用 ${[one.agent, one.model, one.effort, one.speed].filter(Boolean).join(" ")}` : "", clip(one.card.about?.text ?? "", 80)].filter(Boolean).join("｜");
  const names = (list: Project[]) => list.map(one => `${one.name}${one.aliases.length ? `（${one.aliases.join("、")}）` : ""}`).join("、");
  function full(one: Project): string {
    const card = FIELDS.flatMap(key => { const entry = one.card[key]; return entry?.text ? [`${CARD[key]}（${entry.by === "主人" ? "主人写的，你改不了，只能提建议" : `你记的，来自 ${entry.from}`}，${stamp(entry.at)}）：${entry.text}`, ...(entry.hint ? [`  你提过建议，等主人看：${entry.hint.text}`] : [])] : []; });
    const empty = FIELDS.filter(key => !one.card[key]?.text);
    return [`${one.name}${one.hidden ? "（隐藏了）" : ""}${one.remote ? `｜${one.remote}` : ""}`,
      `在哪：${one.places.map(row => `${row.machine} 的 ${row.path}${one.place?.machine === row.machine && one.place.path === row.path ? "（默认）" : ""}`).join("、") || "没有能用的目录"}${unset(one) ? "。还没定默认在哪做" : ""}`,
      `怎么干：${howOf(one) || "没定，照全局的"}`, ...card, ...(empty.length ? [`还空着：${empty.map(key => CARD[key]).join("、")}`] : [])].join("\n");
  }

  /** 写法收拾齐，看得出错的当场说。 */
  function wish(args: Record<string, unknown>): { id: number; change: Settings } {
    const { project, hidden, ...given } = args, one = typeof project === "number" ? book.get(project) : book.need(String(project ?? "")), change: Record<string, unknown> = {};
    const known = ["new_name", "machine", "folder", "agent", "model", "effort", "speed", ...FIELDS];
    for (const [key, value] of Object.entries(given)) {
      if (value === undefined) continue;
      if (!known.includes(key) || typeof value !== "string" || value.length > 4000) throw new Refused(`${key} 没写对`);
      change[key] = !FIELDS.includes(key as Field) && /^(none|)$/i.test(value.trim()) ? null : value.trim();
    }
    if (hidden !== undefined) change.hidden = hidden === true;
    if (!Object.keys(change).length) throw new Refused("没说要改什么");
    if (typeof change.agent === "string") {
      const word = change.agent.replace(/^@/, "").split("@")[0].toLowerCase(), hit = o.agents().find(row => [row.id, row.name.toLowerCase()].includes(word));
      if (!hit) throw new Refused(`没有 ${change.agent} 这个 AI，有：${o.agents().map(row => row.id).join("、") || "一个都没装"}`);
      change.agent = hit.id;
    }
    const agent = change.agent === undefined ? one.agent : change.agent as string | null;
    if ((change.model || change.effort) && o.agents().find(row => row.id === agent)?.models === false) throw new Refused(`${nameOf(agent!)} 用什么模型要在它自己那里定，这里管不了`);
    if (change.speed) { if (!agent) throw new Refused("速度是跟着 AI 走的，要先定用谁（agent）"); speedOf(change.speed); if (!speedy(agent)) throw new Refused(ONLY_CODEX); }
    if (change.machine && !o.machines().some(row => row.name === change.machine)) throw new Refused(`没有叫 ${String(change.machine)} 的电脑，有：${o.machines().map(row => row.name).join("、")}`);
    return { id: one.id, change: change as Settings };
  }
  function apply(args: Record<string, unknown>): Project {
    const { id, change } = wish(args), one = book.set(id, change);
    host?.changed();
    return one;
  }
  const WORD: Record<string, string> = { new_name: "改名叫", machine: "默认在哪台做", folder: "默认的目录", agent: "默认派给", model: "模型", effort: "想多深", speed: "速度", ...CARD };
  const told = (args: Record<string, unknown>, t = chinese) => Object.entries(args).filter(([key, value]) => key !== "project" && value !== undefined)
    .map(([key, value]) => key === "hidden" ? t(value ? "以后不列出来" : "重新列出来") : t("{0}：{1}", fixed(t, WORD[key] ?? key), value === "" || /^none$/i.test(String(value)) ? t("去掉") : key === "agent" ? nameOf(String(value).replace(/^@/, "")) : key === "machine" ? fixed(t, String(value)) : String(value)));
  const refusal = (args: Record<string, unknown>) => { try { wish(args); return undefined; } catch (error) { return error instanceof Error ? error.message : String(error); } };
  const title = (ref: unknown) => { try { return (typeof ref === "number" ? book.get(ref) : book.need(String(ref))).name; } catch { return String(ref); } };

  function manual(body: Record<string, unknown>) {
    const { act, folder, machine, name = "" } = body;
    if (act !== "add" || Object.keys(body).some(key => !["act", "name", "machine", "folder"].includes(key))
      || typeof name !== "string" || typeof folder !== "string" || typeof machine !== "string") throw new Refused("内容没写对");
    if (!o.machines().some(row => row.name === machine && row.online)) throw new Refused("请选一台在线的电脑");
    const path = normalize(folder.trim()).replace(/\/+$/, "");
    if (!/^(?:~)?\//.test(path) || path.length > 1000 || /[\x00-\x1f]/.test(folder) || folder.split("/").includes(".."))
      throw new Refused("请填写完整项目目录，例如 ~/代码/网站，不能选根目录或主目录");
    return { machine, folder: path, name: name.trim() };
  }

  const askDraft = (one: Project, key: string) => {
    book.drafted(one.id);
    host!.tell(`项目 ${one.name} 的名片还空着，在 ${one.places.map(row => `${row.machine} 的 ${row.path}`).join("、")}。\n翻一下它的 README、AGENTS.md、docs、部署脚本，再搜搜你记的事和以前的来信，把看得准的用 draft_project 记下来，写明从哪看来的。拿不准的空着，密码和密钥别记。记完直接结束，不用告诉主人`, key);
  };

  const S = (description: string) => Type.String({ description, maxLength: 4000 }), O = (description: string) => Type.Optional(S(description));
  const Card = { about: O("一句话，做什么的"), aliases: O("别人还怎么叫它，用顿号隔开，例如 官网、登录页"), envs: O("有哪些环境，各自的网址"), deploy: O("怎么上线：哪个分支、跑什么、谁点"), people: O("谁负责什么"), notes: O("要留意的，例如哪里不许动") };
  return {
    id: "projects",
    open: given => { host = given; nextLook = 0; },
    close: () => { host = undefined; },
    tick() {
      const now = o.now();
      if (!host || now < nextLook) return;
      nextLook = now + LOOK;
      o.survey?.();
      const today = book.asked(now - DAY);
      if (today.count >= DAILY || now - today.last < GAP) return;
      const one = book.blank(now - LIVE);
      if (one) askDraft(one, `draft:${one.id}`);
    },
    now() {
      const list = book.list();
      return { label: "主人的项目（派活、建 issue 时 project 写名字就行，程序知道在哪；别人说的多半也是其中一个）", rows: [...list.slice(0, SHOW).map(line), ...(list.length > SHOW ? [clip(`别的：${names(list.slice(SHOW))}`, 1200)] : [])] };
    },
    named(text) {
      const found = new Map<number, Project>();
      // 前面紧挨着字母数字的是邮箱。名字后面紧跟着中文是常事，所以拿名字去对，不靠空格断开。
      for (const [, rest] of text.matchAll(/(?<![A-Za-z0-9._%+-])@(?=(\S{1,60}))/gu)) {
        const word = rest.toLowerCase(), hits = book.all().flatMap(one => [one.name, ...one.aliases].map(name => ({ one, name: name.toLowerCase() }))).filter(({ name }) => word.startsWith(name) && !/^[a-z0-9_-]/i.test(/[a-z0-9]$/i.test(name) ? word.slice(name.length) : ""));
        const best = hits.sort((a, b) => b.name.length - a.name.length)[0];
        if (best) found.set(best.one.id, best.one);
      }
      return found.size ? [...found.values()].map(one => `主人 @ 的 ${one.name} 是他的项目。${full(one)}`).join("\n") : undefined;
    },
    page: {
      name: "项目",
      view: (): ProjectsView => ({
        projects: book.all().map(({ id, name, remote, aliases, agent, model, effort, speed, place, places, hidden, used, card }) => ({ id, name, remote, aliases, agent, model, effort, speed, place, places, hidden, used, about: clip(card.about?.text ?? "", 160), hints: FIELDS.filter(key => card[key]?.hint).length, noted: Math.max(0, ...FIELDS.flatMap(key => [card[key]?.at ?? 0, card[key]?.hint?.at ?? 0])) })),
        machines: o.machines().map(row => ({ ...row, most: o.most(row.name) })), agents: o.agents().map(({ id, name, models }) => ({ id, name, models: models !== false })),
      }),
      show: (item): ProjectDetail => {
        const project = book.get(Number(item));
        return { card: project.card, ...(o.releaseTarget ? { releaseProfiles: book.releaseProfiles(project.id) } : {}) };
      },
      async press(body) {
        if (body.act === "add") {
          const args = manual(body);
          const created = await host!.byHand("add_project_by_hand", args, `添加项目：${args.machine} · ${args.folder}`);
          host?.changed();
          return { created: Number(created) };
        }
        if (body.act === "most") {
          const count = Number(body.count), machine = o.machines().find(row => row.name === body.machine);
          if (!machine || !Number.isInteger(count) || count < MOST_RANGE[0] || count > MOST_RANGE[1]) throw new Refused(`一台电脑同时做几个，写 ${MOST_RANGE[0]} 到 ${MOST_RANGE[1]}`);
          o.setMost(machine.name, count);
        } else {
          const one = book.get(Number(body.project));
          if (body.act === "release_target" && o.releaseTarget) return { ...await o.releaseTarget(one.id, String(body.remoteName ?? "")) };
          if (body.act === "release_profile" && o.releaseTarget) {
            const spec = checkedReleaseProfile(body.profile);
            const live = await o.releaseTarget(one.id, spec.remoteName);
            if (live.ref !== spec.ref || live.targetKey !== spec.targetKey) throw new Refused("实际地址或分支变了，请重新核对");
            const profile = book.setReleaseProfile(one.id, spec, "主人在项目页确认");
            o.releaseRisk?.(profile, one.name);
            host?.changed();
            return { ...profile };
          }
          if (body.act === "set" && body.set && typeof body.set === "object" && !Array.isArray(body.set)) {
            const args = { ...body.set as Record<string, unknown>, project: one.name };
            await host!.byHand("set_project", args, `改了项目 ${one.name}：${told(args).join("；")}`);
          } else if (body.act === "hint" && FIELDS.includes(body.field as Field)) book.hint(one.id, body.field as Field, body.take === true);
          else if (body.act === "drop") book.drop(one.id, String(body.machine), String(body.path));
          else if (body.act === "draft") askDraft(one, `draft:${one.id}:${o.now()}`);
          else throw new Refused("项目页上没有这种事");
        }
        host?.changed();
      },
    },
    actions: [
      { name: "add_project_by_hand", level: "change", waits: true, repeats: true, ownerNowOnly: true, offered: () => false,
        description: "主人在设置里手动添加项目", params: Type.Object({}),
        preview: args => `添加项目：${args.machine} · ${args.folder}`,
        async run(args) {
          try {
            const { machine, folder, name } = manual({ ...args, act: "add" });
            const repo = o.checkFolder ? await o.checkFolder(machine, folder) : { path: folder, remote: null };
            if (!repo || !host) throw new Refused("没能确认这个目录，请检查路径、读取权限和执行端版本");
            return { ok: true, silent: true, text: String(book.register(machine, repo, name).id) };
          } catch (error) {
            if (error instanceof Refused) return { ok: false, text: error.message };
            throw error;
          }
        } },
      { name: "look_projects", level: "look", description: "看主人的项目。不写 project 就列全部；写了就看那一个：在哪几台电脑、默认怎么做、名片上的环境网址、怎么上线、谁负责什么。",
        params: Type.Object({ project: O("看哪一个，写名字或别名") }), preview: args => args.project ? `看项目 ${args.project}` : "看有哪些项目",
        run: args => {
          try { const list = book.list(); return Promise.resolve({ ok: true, text: args.project ? full(book.need(args.project)) : list.map(line).join("\n") || "还没有。主人在哪个仓库里开过 Codex、Claude，或者你在哪派过活，就自动登记" }); }
          catch (error) { if (error instanceof Refused) return Promise.resolve({ ok: false, text: error.message }); throw error; }
        } },
      { name: "draft_project", level: "look", mainOnly: true, own: () => true,
        description: "把你看到的、跟一个项目有关、以后用得着的事记到它的名片上：来信里说的、仓库说明里写的。看得准才记，一栏整段重写，原来还对的要留着。主人写过的那一栏你盖不掉，只留成建议，他自己看。密码和密钥别记。主人自己说的用 set_project。",
        params: Type.Object({ project: S("哪个项目，写名字"), from: S("从哪看来的，写清楚，例如 README.md、小王 12-25 在群里说的"), ...Card }),
        preview: args => `记项目 ${args.project} 的名片`, trace: args => `记了项目 ${args.project} 的名片：${FIELDS.filter(key => args[key] !== undefined).map(key => CARD[key]).join("、")}（${args.from}）`,
        run: ({ project, from, ...rows }) => {
          try {
            if (!from?.trim()) throw new Refused("要写从哪看来的（from）");
            if (!FIELDS.some(key => rows[key] !== undefined)) throw new Refused("没写要记什么");
            const one = book.need(project), hints = book.draft(one.id, rows, clip(from, 100));
            host?.changed();
            return Promise.resolve({ ok: true, text: hints.length ? `记好了。${hints.map(key => CARD[key]).join("、")}是主人写过的，没有动，留成了建议` : "记好了" });
          } catch (error) { if (error instanceof Refused) return Promise.resolve({ ok: false, text: `没记：${error.message}` }); throw error; }
        } },
      { name: "set_project", level: "change", repeats: true, waits: true, mainOnly: true, ownerNowOnly: true, own: () => true,
        description: "照主人说的改一个项目：“moka 以后都在 linux 上做”“这个项目默认用 Codex”“它也叫官网”“测试环境是这个网址”。只改他说到的。他说的只是这一次，就别改这里，派活时写上就行。",
        params: Type.Object({ project: S("哪个项目，写名字"), new_name: O("改成什么名字"), machine: O("以后默认在哪台电脑做，写眼前情况里的名字；none 是不定"), folder: O("那台上不止一份时，默认用哪个目录"), agent: O("以后默认派给谁，例如 codex；none 是照全局的"), model: O("默认用什么模型，照主人说的写；要一起定 agent，或者已经定过"), effort: O("默认想多深，例如 high"), speed: O("默认速度：fast 更快也更费额度，standard 是标准，none 是照 Codex 自己的设置。只有 Codex 有"), hidden: Type.Optional(Type.Boolean({ description: "true 是以后别列出来" })), ...Card }),
        refuse: refusal, about: args => title(args.project),
        preview: (args, t = chinese) => t("改项目 {0}\n{1}", title(args.project), told(args, t).join("\n")), trace: (args, t = chinese) => t("改了项目 {0}：{1}", title(args.project), told(args, t).join(t("；"))),
        run: args => {
          try { return Promise.resolve({ ok: true, silent: true, text: `改好了。${line(apply(args))}` }); }
          catch (error) { if (error instanceof Refused) return Promise.resolve({ ok: false, text: error.message }); throw error; }
        } },
    ],
  };
}
/** 输入框里能 @ 的项目。 */
export const mentioned = (book: Projects | undefined) => (book?.list() ?? []).map(one => ({ id: one.name, aliases: one.aliases, note: one.place ? `默认 ${one.place.machine}` : [...new Set(one.places.map(row => row.machine))].join("、") || "没有能用的目录" }));
