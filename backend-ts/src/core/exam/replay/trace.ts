import type { SourceEventLine } from "../../../pi/inbox/sourceEvent.ts";
import type { Core } from "../../core.ts";
import type { Sorter } from "../../sort.ts";
import { buildTools } from "../../tools.ts";
import { toolText } from "../../toolPrivacy.ts";
import { failureReason, type Reason } from "./outcomes.ts";

/** e 是库里的原件号，i 是它在输入里排第几，从 1 数。 */
export interface Origin { e: number; i: number }
interface Where { turn: number; mails: number[]; sources: Origin[] }
type Route = { mail: number; to: string; fallback: boolean };
export type SortNote = { ok: true; routes: Route[] } | { ok: false; kind: "timeout" | "bad_json" | "model"; text?: string };
type Body =
  | { type: "turn"; from: string; todo?: number } & Where
  | { type: "call"; call: number; n: number; tool: string; args: unknown; status: string; ms?: number; retryOf?: number; reason?: Reason; text?: string;
      /** 读取类的结果里就是原话，只给长度。 */ withheld?: number; links: { todos: number[]; jobs: number[]; actions: number[]; originals: Origin[] } } & Where
  | { type: "model_error"; kind: string; text: string } & Where
  | { type: "sort"; batch: number; mails: number[]; sources: Origin[]; ok: boolean; routes?: Route[]; kind?: string; text?: string }
  | { type: "end"; ok: boolean };
/** 回放的逐条记录，只在本机看。遮盖尽力而为，不能当成可以公开的材料。 */
export type TraceEvent = Body & { seq: number };

const HIDE = "▇", RUN = 6;
const REF = /(?<![A-Za-z0-9])([TJAERG])(\d+)(?![A-Za-z0-9])/g;
const PLAIN = /^(?:[TJAERG]\d+|matter:v1:[0-9a-f]+|\d{4}-\d\d-\d\d(?:[ T]\d\d:\d\d(?::\d\d(?:\.\d+)?)?(?:Z|[+-]\d\d:\d\d)?)?)$/;
// 这些工具的回执是程序写的。别的工具成功时带回来的可能就是聊天和文件原文。
const RECEIPTS = /^(?:save_todo|update_matter|tell_owner|ask_owner|draft_reply|job_\w+|schedule_review|dingtalk_send)$/;

/** 遮盖内容，留下程序自己的话、编号和选项。认得的词只来自工具参数表。 */
export function masker(known: { keys?: Iterable<string>; words?: Iterable<string> } = {}) {
  const keys = new Set(known.keys), words = new Set(known.words);
  const people = new Set<string>(), grams = new Set<string>(), texts = new Map<string, number>(), odd = new Map<string, number>();
  const label = (value: string) => {
    if (!texts.has(value)) texts.set(value, texts.size + 1);
    return `text#${texts.get(value)}(${value.length})`;
  };
  const key = (name: string) => {
    if (keys.has(name)) return name;
    if (!odd.has(name)) odd.set(name, odd.size + 1);
    return `unknown_key_${odd.get(name)}`;
  };
  const heard = (text: string) => { for (let i = 0; i + RUN <= text.length; i++) grams.add(text.slice(i, i + RUN)); };
  const person = (name: string) => { for (const one of [name, ...name.split(/[\s()（）@＠]+/)]) if (one.length > 1) people.add(one); };
  function args(value: unknown, own?: Set<string>): unknown {
    if (typeof value === "string") {
      if (words.has(value) || PLAIN.test(value)) return value;
      heard(value);
      if (value.length > 1) own?.add(value);
      return label(value);
    }
    if (Array.isArray(value)) return value.map(one => args(one, own));
    if (value && typeof value === "object") return Object.fromEntries(Object.entries(value).map(([name, one]) => [key(name), args(one, own)]));
    return value;
  }
  function text(raw: string, options: { own?: Set<string>; codes?: boolean; max?: number } = {}) {
    const keep = (inside: string) => keys.has(inside) || words.has(inside) || options.codes && /^[a-z]+(?:_[a-z]+)*$/.test(inside) && !people.has(inside) && !options.own?.has(inside);
    let said = toolText("", raw.split(/\n\s*Received arguments:/)[0]);
    said = said.replace(/^( {2}- )([^:\n]+)(?=: )/gm, (_, dash, path) => dash + path.split(/([./])/).map((part: string) => /^(?:[./]|\d*|root)$/.test(part) ? part : key(part)).join(""))
      .replace(/[a-z][\w+.-]*:\/\/[^\s"'”」，。]+/gi, "[url]").replace(/(?<![\w.])(?:~|\.{1,2})?(?:\/[^\s/"'“”，。；、:：]+){2,}/g, "[path]")
      .replace(/“([^”]*)”|"([^"]*)"|「([^」]*)」|『([^』]*)』|‘([^’]*)’|(?<!\w)'([^']*)'/g, (all, ...parts) => {
        const inside = parts.slice(0, 6).find(part => part !== undefined) ?? "";
        return keep(inside) ? all : all[0] + HIDE + all.at(-1);
      });
    for (const one of [...people, ...options.own ?? []].sort((a, b) => b.length - a.length)) if (!keep(one)) said = said.replaceAll(one, HIDE);
    const hidden = new Uint8Array(said.length);
    for (let i = 0; i + RUN <= said.length; i++) if (grams.has(said.slice(i, i + RUN))) hidden.fill(1, i, i + RUN);
    said = [...Array(said.length).keys()].map(i => hidden[i] ? HIDE : said[i]).join("").replace(/(?<![0-9a-f])\d{7,}(?![0-9a-f])/g, "#").replace(new RegExp(`${HIDE}+`, "g"), HIDE);
    const max = options.max ?? 600;
    return said.length > max ? said.slice(0, max) + "…" : said;
  }
  return { args, text, heard, person, know(more: { keys: Iterable<string>; words: Iterable<string> }) { for (const one of more.keys) keys.add(one); for (const one of more.words) words.add(one); } };
}

/** 工具参数表里写明的字段名和选项。 */
function vocabulary(core: Core) {
  const keys = new Set<string>(), words = new Set<string>();
  const walk = (node: any) => {
    if (!node || typeof node !== "object") return;
    for (const value of [...Array.isArray(node.enum) ? node.enum : [], node.const]) if (typeof value === "string") words.add(value);
    for (const [name, child] of Object.entries(node.properties ?? {})) { keys.add(name); walk(child); }
    for (const child of [node.items, ...node.anyOf ?? [], ...node.allOf ?? [], ...node.oneOf ?? []]) walk(child);
  };
  for (const tool of buildTools(core)) { words.add(tool.name); walk(tool.parameters); }
  return { keys, words };
}

/** 看着一批分拣，不改它的回答和报错。超时以后才到的不再记。 */
export async function watchSort(work: ReturnType<Sorter>, signal: AbortSignal, mails: number[], note: (one: SortNote) => void) {
  let told = false;
  const once = (one: SortNote) => { if (!told) { told = true; note(one); } };
  const late = () => once({ ok: false, kind: "timeout" });
  if (signal.aborted) late();
  signal.addEventListener("abort", late, { once: true });
  try {
    const answers = await work;
    once({ ok: true, routes: mails.map(mail => ({ mail, to: answers.get(mail)?.to ?? "wake", fallback: !answers.has(mail) })) });
    return answers;
  } catch (error) {
    once({ ok: false, kind: error instanceof SyntaxError ? "bad_json" : "model", text: error instanceof Error ? error.message : String(error) });
    throw error;
  } finally { signal.removeEventListener("abort", late); }
}

/** 只读流水，从上次看到的地方接着看。回调的返回值不用，它坏了也不影响回放。 */
export function tracer(send: (event: TraceEvent) => void, toId: (nativeId: string) => number) {
  const mask = masker(), sorts: Body[] = [], origins = new Map<number, Origin[]>();
  let core: Core | undefined, at = 0, seq = 0, dropped = 0, batch = 0;
  let where: Where = { turn: 0, mails: [], sources: [] }, n = 0, failed = new Map<string, number>();

  const give = (body: Body) => { try { send(JSON.parse(JSON.stringify({ seq: ++seq, ...body }))); } catch { dropped++; } };
  const sourcesOf = (mail: number) => {
    if (!origins.has(mail)) origins.set(mail, core!.store.all<{ id: number; native_id: string }>(`select s.id,s.native_id from source_inbox b join source_events s on s.id=b.source_id
      where b.inbox_id=? and s.source='dingtalk' order by s.id`, mail).map(row => ({ e: row.id, i: toId(row.native_id) })));
    return origins.get(mail)!;
  };
  const all = (mails: number[]) => mails.flatMap(sourcesOf);

  function begin(turn: number, text: string) {
    const mails = [...(/^(?:#\d+ )+/.exec(text)?.[0] ?? "").matchAll(/\d+/g)].map(one => Number(one[0]));
    where = { turn, mails, sources: all(mails) }; n = 0; failed = new Map();
    const first = core!.store.get("select who,todo from inbox where id=?", mails[0] ?? 0);
    give({ type: "turn", ...where, from: first?.who ?? "self", ...(first?.todo ? { todo: first.todo } : {}) });
  }

  function call(row: { id: number; name: string; args: string; status: string | null; ms: number | null; result: string | null; action: number | null }) {
    if (!known.has(row.name)) learn();
    const args = JSON.parse(row.args), own = new Set<string>(), shown = mask.args(args, own);
    const status = row.status ?? "unknown", result = row.result ?? "", open = status === "failed" || RECEIPTS.test(row.name);
    const refs = { T: new Set<number>(), J: new Set<number>(), A: new Set<number>(), E: new Set<number>() } as Record<string, Set<number>>;
    for (const [, kind, id] of `${JSON.stringify(shown)} ${open ? result.split(/\n\s*Received arguments:/)[0] : ""}`.matchAll(REF)) refs[kind]?.add(Number(id));
    for (const id of [args?.sourceId, ...Array.isArray(args?.sourceIds) ? args.sourceIds : []]) if (Number.isSafeInteger(id)) refs.E.add(id);
    if (row.action) refs.A.add(row.action);
    const originals = [...refs.E].flatMap(e => {
      const found = core!.store.get<{ native_id: string }>("select native_id from source_events where id=? and source='dingtalk'", e);
      return found ? [{ e, i: toId(found.native_id) }] : [];
    });
    const retryOf = failed.get(row.name), reason = status === "failed" ? failureReason(result) : undefined, tool = /^[A-Za-z][\w.-]{0,63}$/.test(row.name) ? row.name : "other";
    give({ type: "call", ...where, call: row.id, n: ++n, tool, args: shown, status, ...(row.ms === null ? {} : { ms: row.ms }),
      ...(retryOf ? { retryOf } : {}), ...(reason ? { reason } : {}), ...(reason === "unavailable" ? { text: `Tool ${tool} not found` } : open ? { text: mask.text(result, { own }) } : { withheld: result.length }),
      links: { todos: [...refs.T], jobs: [...refs.J], actions: [...refs.A], originals } });
    if (status === "failed") failed.set(row.name, row.id);
  }

  let known = new Set<string>();
  const learn = () => { const now = vocabulary(core!); known = now.words; mask.know(now); };

  /** final 时还没有结果的也照实写出来，不再等。 */
  function pump(final = false) {
    if (!core) return;
    for (const one of sorts.splice(0)) give(one);
    const rows = core.store.all(`select j.id,j.kind,j.turn,j.status name,j.text args,r.status,r.duration_ms ms,r.result,r.action_id action
      from journal j left join tool_results r on r.call_id=j.id where j.id>? and j.kind in ('turn','call','model_error') order by j.id`, at);
    for (const row of rows) {
      if (!final && row.kind === "call" && row.status === "running") break;
      at = row.id;
      if (row.kind === "turn") begin(row.turn, row.args);
      else if (row.kind === "call") call(row as never);
      else give({ type: "model_error", ...where, kind: row.name ?? "unknown", text: mask.text(row.args, { codes: true, max: 300 }) });
    }
  }

  return {
    attach(one: Core) { core = one; learn(); },
    /** 已经到了的原件，用来认出抄过来的原话和人名。 */
    arrived(line: SourceEventLine) {
      mask.heard(line.text); mask.person(line.sender.name ?? ""); mask.person(line.chat.label ?? "");
      for (const [, name] of line.text.matchAll(/[@＠]([^\s@＠，,：:。]{2,16})/g)) mask.person(name);
    },
    sorting(mails: number[]) {
      const id = ++batch;
      return (one: SortNote) => { sorts.push({ type: "sort", batch: id, mails, sources: all(mails), ...one, ...("text" in one && one.text ? { text: mask.text(one.text, { codes: true, max: 300 }) } : {}) }); };
    },
    pump,
    finish(ok: boolean) { try { pump(true); } finally { give({ type: "end", ok }); } },
    counts: () => ({ events: seq, dropped }),
  };
}
