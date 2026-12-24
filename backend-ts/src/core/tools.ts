import type { ToolDefinition } from "@earendil-works/pi-coding-agent";
import { type Static, type TObject, Type } from "typebox";
import { parseTime, stamp } from "./clock.ts";
import type { Core } from "./core.ts";
import { byOwner, parseRef, Refused, type Turn } from "./turn.ts";
import { todoLine } from "./view.ts";

const MAX_TOOLS = 30;
const S = (description: string) => Type.String({ description });
const O = (description: string) => Type.Optional(Type.String({ description }));
const oneOf = <T extends string>(values: T[], description: string) => Type.Unsafe<T>({ type: "string", enum: values, description });

function idOf(text: string, kind: string): number {
  const ref = parseRef(text);
  if (!ref || ref.kind !== kind) throw new Refused(`编号要写成 ${kind}3 这样`);
  return ref.id;
}
function future(core: Core, text: string): number {
  const at = parseTime(text);
  if (at === undefined) throw new Refused(`时间看不懂：${text}，要写成 YYYY-MM-DD HH:mm`);
  if (at <= core.clock.now()) throw new Refused(`${stamp(at)} 已经过去了，现在是 ${stamp(core.clock.now())}`);
  return at;
}

export function buildTools(core: Core): ToolDefinition[] {
  const { store, clock, alarms, gate, journal } = core;
  const did = (turn: Turn, text: string) => { turn.did.push(text); journal.add("did", { turn: turn.id, text }); return text; };

  function tool<P extends TObject>(name: string, description: string, parameters: P, work: (args: Static<P>, turn: Turn) => string | Promise<string>): ToolDefinition {
    return {
      name, label: name, description, parameters, executionMode: "sequential",
      async execute(_id: string, args: unknown) {
        const turn = core.loop.current;
        const answer = async (): Promise<string> => {
          if (!turn || turn.void) return "这一回合已经作废，什么都没做";
          if (++turn.tools > MAX_TOOLS) return "这一回合用工具的次数到上限了，先收尾";
          try { return await work(args as Static<P>, turn); } catch (error) {
            if (error instanceof Refused) return `没做：${error.message}`;
            throw error;
          }
        };
        const text = await answer();
        core.options.onTool?.(name, args, text);
        return { content: [{ type: "text", text }], details: undefined };
      },
    } as ToolDefinition;
  }

  const base = [
    tool("save_todo", "新建或更新一件待办。没完的事必须写下一步；定了时间，到点程序会叫醒你。改了下一步，旧的时间自动作废。", Type.Object({
      id: O("更新哪一件，例如 T3；新建就不填"),
      title: O("几个字的名字，新建必填"),
      want: O("主人（或提的人）要的结果和要求，新建必填；要求变了就整段改写"),
      known: O("现在知道的情况，整段改写"),
      state: Type.Optional(oneOf(["open", "done", "stopped"], "open 还在办（默认），done 办完了，stopped 不办了")),
      next: Type.Optional(oneOf(["do_now", "ask_owner", "check_at", "wait_for"], "没完必填。do_now 接着做；ask_owner 等主人回答；check_at 到时再看；wait_for 等别人或等一个结果")),
      next_step: O("没完必填。下一步具体做什么、问什么、等谁"),
      next_at: O("几点叫醒你。check_at 必填；另外几种填了，就是到时还没动静便叫醒你"),
      look_first: O("到时候回来，先看哪些可能变了的东西"),
    }), (args, turn) => store.tx(() => {
      const now = clock.now();
      const state = args.state ?? "open";
      const old = args.id ? store.get("select * from todos where id=?", idOf(args.id, "T")) : undefined;
      if (args.id && !old) throw new Refused(`没有 ${args.id}`);
      if (!old && (!args.title?.trim() || !args.want?.trim())) throw new Refused("新建要写 title 和 want");
      if (old?.state === "stopped" && state === "open" && turn.from !== "owner") throw new Refused(`T${old.id} 是停掉的，只有主人说继续才能继续`);
      let at: number | undefined;
      if (state === "open") {
        if (!args.next || !args.next_step?.trim()) throw new Refused("还没完的事必须写 next 和 next_step");
        if (args.next === "check_at" && !args.next_at) throw new Refused("check_at 要写 next_at");
        if (args.next_at) at = future(core, args.next_at);
      }
      const words = old ? JSON.parse(old.words) as Array<{ at: number; text: string }> : [];
      if (turn.from === "owner") for (const mail of turn.mails) if (!words.some(w => w.at === mail.said_at && w.text === mail.body)) words.push({ at: mail.said_at, text: mail.body });
      const fields = {
        title: args.title ?? old?.title, want: args.want ?? old?.want, known: args.known ?? old?.known ?? "", look_first: args.look_first ?? old?.look_first ?? "",
        words: JSON.stringify(words), state, next_kind: state === "open" ? args.next! : null, next_text: state === "open" ? args.next_step! : null, next_at: at ?? null, updated_at: now,
      };
      const id = old ? old.id as number : store.insert("todos", { ...fields, by_owner: byOwner(turn) ? 1 : 0, by_name: turn.name, created_at: now });
      if (old) store.run(`update todos set ${Object.keys(fields).map(key => `${key}=?`).join(",")} where id=?`, ...Object.values(fields), id);
      if (state === "stopped") core.stop([`T${id}`], "待办停了");
      alarms.voidForTodo(id, state === "open");
      if (at) alarms.set({ at, why: args.next_step!, todo: id, fromTodo: true, byOwner: old ? !!old.by_owner : byOwner(turn) });
      const row = store.get("select * from todos where id=?", id)!;
      return did(turn, `${old ? "更新" : "记下"}待办 T${id} ${row.title}：${state === "open" ? `${at ? `${stamp(at)} ` : ""}${args.next_step}` : state === "done" ? "办完了" : "停了"}`);
    })),

    tool("set_alarm", "定一个闹钟。写了 say 就是给主人的提醒，到点原样送到，不经过你；没写 say 就是到点叫醒你做 why 里写的事。跟某件待办有关的下次再看，用 save_todo 的 next_at 就行。", Type.Object({
      at: S("几点响"), why: S("为什么定、到时候要做什么"), say: O("到点原样说给主人的话"),
      repeat: Type.Optional(oneOf(["daily", "weekly", "monthly"], "要重复才填")),
    }), (args, turn) => {
      const at = future(core, args.at);
      const id = alarms.set({ at, why: args.why, say: args.say, repeat: args.repeat, byOwner: byOwner(turn) });
      return did(turn, `定了${args.say ? "提醒" : "闹钟"} R${id}：${stamp(at)} ${args.say ?? args.why}`);
    }),

    tool("stop", "停掉、取消或收起：待办 T、等着执行的动作或卡片 A、闹钟 R。停一件待办，它名下的动作和闹钟一起停。返回真正停到了哪一步。", Type.Object({
      ids: Type.Array(Type.String(), { minItems: 1, description: "例如 [\"T3\"] 或 [\"A5\",\"R2\"]" }),
    }), (args, turn) => did(turn, core.stop(args.ids, turn.from === "owner" ? "主人叫停" : "你自己收起的"))),

    tool("release_action", "主人说了话以后，正在倒数的动作会先按住。读完主人的话，确定他还要做，就用这个放行；不要了就用 stop。", Type.Object({ id: S("例如 A5") }),
      (args, turn) => { const text = gate.release(idOf(args.id, "A"), turn); journal.add("did", { turn: turn.id, text }); return text; }),

    tool("check_action", "查一个结果不清楚的动作，到底做成了没有。", Type.Object({ id: S("例如 A5") }), (args, turn) => gate.check(idOf(args.id, "A"), turn)),

    tool("tell_owner", "主动找主人说一句（主人的回合里用不着，直接回话就行）。", Type.Object({
      text: S("要说的话，先说结果"),
      when: Type.Optional(oneOf(["now", "next_report"], "now 现在就说（默认）；next_report 不急，放进下一次早上 8 点或晚上 8 点的汇报")),
    }), (args, turn) => {
      if (turn.from === "owner") throw new Refused("这是主人的回合，把要说的写在最后的回话里就行");
      const later = args.when === "next_report";
      core.record("proactive", args.text, "主动", turn, later);
      core.changed();
      return did(turn, `${later ? "放进下次汇报" : "告诉主人"}：${args.text}`);
    }),

    tool("remember", "记一条以后用得上的事。kind 用 owner 的会一直放在你眼前，只放主人本人的作息、家人、偏好这类；其他用 fact，要用时再搜。主人的偏好只从他本人说的和做的来。", Type.Object({
      kind: oneOf(["owner", "fact"], "owner 关于主人；fact 其他"), text: S("一句话，写明是谁什么时候说的"), replace: O("要改写或作废的旧条目里的一段原文"),
    }), (args, turn) => {
      if (args.replace) store.run("delete from memory where kind=? and instr(text, ?)>0", args.kind, args.replace);
      store.insert("memory", { kind: args.kind, text: args.text, source: turn.from === "owner" ? "主人说的" : `来自${turn.name}`, at: clock.now() });
      return did(turn, `记住了：${args.text}`);
    }),

    tool("look_history", "翻以前的对话、来信、待办和记忆。", Type.Object({ query: S("要找的词，几个词用空格隔开，有一个对上就算"), limit: Type.Optional(Type.Integer({ minimum: 1, maximum: 40 })) }), args => {
      const words = args.query.split(/\s+/).filter(Boolean).slice(0, 6);
      const limit = args.limit ?? 15;
      const search = (table: string, columns: string, where = "1") => store.all(`select * from ${table} where ${where} and (${words.map(() => `instr(${columns}, ?)>0`).join(" or ") || "0"}) order by id desc limit ${limit}`, ...words);
      const lines = [
        ...search("conversation", "text").map(row => `${stamp(row.at)} ${({ owner: "主人", reply: "你", proactive: "你", reminder: "提醒", system: "程序" } as Record<string, string>)[row.how]}：${row.text}`),
        ...search("inbox", "body", "who in ('other','ai','feed')").map(row => `${stamp(row.said_at)} ${row.name}（${row.channel}）：${row.body}`),
        ...search("todos", "title||want||known").map(row => `${todoLine(core, row, true)}｜${({ open: "在办", stopped: "停了", done: "办完了" } as Record<string, string>)[row.state]}`),
        ...search("memory", "text", "kind in ('owner','fact')").map(row => `记忆（${stamp(row.at)}，${row.source}）：${row.text}`),
      ];
      return lines.join("\n") || "没找到";
    }),
  ];

  // 包里的动作：看的直接做，其余都交给关口。
  const outside = [...core.actions.values()].map(action => {
    if (action.level === "look") return tool(action.name, action.description, action.params, async args => (await action.run(args, "")).text);
    const parameters = Type.Object({ ...action.params.properties, todo: O("属于哪件待办，例如 T3") });
    return tool(action.name, action.description, parameters, (args, turn) => {
      const { todo, ...rest } = args as Record<string, unknown> & { todo?: string };
      return gate.request(action.name, rest, turn, todo ? idOf(todo, "T") : undefined);
    });
  });
  return [...base, ...outside];
}
