import type { openSessions, Session } from "./sessions.ts";

/** 一句话拆成词：英文数字按词，中文每两个字一段。哪个词说明不了什么，看有多少个会话里都有它，不另外列词表。 */
export function terms(text: string): Set<string> {
  const flat = text.replace(/https?:\/\/\S+/gi, " ").toLowerCase(), out = new Set<string>();
  for (const [word] of flat.matchAll(/[a-z0-9][a-z0-9_.-]*[a-z0-9]/g)) for (const one of [word, ...word.split(/[_.-]+/)]) if (one.length >= 2) out.add(one);
  for (const [run] of flat.matchAll(/[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}ー]{2,}/gu)) for (let i = 0; i + 1 < run.length; i++) out.add(run.slice(i, i + 2));
  return out;
}

interface Line { at: number; text: string; words: Set<string> }
interface Doc { size: number; lines: Line[]; count: Map<string, number>; total: number }
export interface Hit { one: Session; /** 最对得上的那句。 */ at: number; text: string }
/** 贴进来的日志很长，只看开头。 */
const LONG = 2000;
const MOST = 5;
/** 会话有几百个，边算边让出主线程，网页和设备才不会顿。 */
export function breather(every = 25): () => Promise<void> {
  let at = performance.now();
  return async () => { if (performance.now() - at < every) return; await Bun.sleep(0); at = performance.now(); };
}

/**
 * 主人自己的会话里搜他说过的话。2026-12-29 拿他真实的会话量过：只比项目名和标题，第一个就对的一成左右；比全文四到六成。
 * 所以只列候选，是不是由玄武翻开看。
 */
export function openSearch(sessions: Pick<ReturnType<typeof openSessions>, "heard" | "title" | "byOwner">) {
  const docs = new Map<string, Doc>(), pause = breather();
  async function read(one: Session): Promise<Doc | undefined> {
    const had = docs.get(one.id);
    try {
      const { size, said } = await sessions.heard(one, had?.size);
      if (!said) return had;
      // 子 agent、别的 AI 叫起来的不算主人的，文件没变就不用再认一次。
      if (!sessions.byOwner(one)) said.length = 0;
      const lines: Line[] = [], count = new Map<string, number>();
      const add = (words: Set<string>) => { for (const word of words) count.set(word, (count.get(word) ?? 0) + 1); };
      for (const { at, text } of said) {
        const start = text.slice(0, LONG), words = terms(start);
        lines.push({ at, text: start, words });
        add(words);
        await pause();
      }
      add(terms(sessions.title(one)));
      const doc = { size, lines, count, total: [...count.values()].reduce((sum, n) => sum + n, 0) };
      docs.set(one.id, doc);
      return doc;
    } catch { return undefined; } // 正在归档、坏了的，不耽误别的
  }
  return async (list: Session[], query: string, signal?: AbortSignal): Promise<Hit[]> => {
    const words = [...terms(query)], all: Array<{ one: Session; doc: Doc }> = [];
    for (const one of list) {
      if (signal?.aborted) return [];
      const doc = await read(one);
      if (doc?.lines.length) all.push({ one, doc });
      await pause();
    }
    const average = all.reduce((sum, { doc }) => sum + doc.total, 0) / (all.length || 1) || 1;
    // BM25：少见的词分量重，长会话不因为长就占便宜。
    const rare = new Map(words.map(word => { const n = all.filter(({ doc }) => doc.count.has(word)).length; return [word, n ? Math.log(1 + (all.length - n + 0.5) / (n + 0.5)) : 0]; }));
    const weigh = (line: Line) => words.reduce((sum, word) => sum + (line.words.has(word) ? rare.get(word)! : 0), 0);
    return all.map(({ one, doc }) => ({ one, doc, score: words.reduce((sum, word) => { const n = doc.count.get(word) ?? 0; return sum + rare.get(word)! * n * 2.2 / (n + 1.2 * (0.25 + 0.75 * doc.total / average)); }, 0) }))
      .filter(hit => hit.score > 0).sort((a, b) => b.score - a.score).slice(0, MOST)
      .map(({ one, doc }) => { const best = doc.lines.reduce((top, line) => weigh(line) > weigh(top) ? line : top); return { one, at: best.at, text: best.text }; });
  };
}
