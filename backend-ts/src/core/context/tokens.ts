/**
 * 本机没有各家模型的分词表，这里按字的种类估，宁可多算。
 * 系数用 o200k_base 离线核过：中英文档、代码、JSON、路径、十六进制、base64、生僻字和表情都不低估。
 * 服务商回执到了还会再校一次，见 budget.ts。
 */
export interface Counter { id: string; text(text: string): number; image: number }

/** 常用字一个字最多算一个，生僻字常被拆成两三个。 */
const common = new Set<string>();
{
  const decoder = new TextDecoder("gbk");
  for (let high = 0xb0; high <= 0xd7; high++) for (let low = 0xa1; low <= 0xfe; low++) common.add(decoder.decode(new Uint8Array([high, low])));
}
const PART = /[A-Z]?[a-z]+|[A-Z]+|[0-9]+|\s+|[!-/:-@[-`{-~]+|[\u3400-\u9fff]|[\u3040-\u30ff\uac00-\ud7af]|[\u0080-\u2fff]|[\u3000-\u303f\uff00-\uffef]|[^]/gu;

/** 哈希、密文、base64 这类又长又乱的，大约三个字符两个 token，按单词估会少算。 */
const DENSE = /[A-Za-z0-9+/=]{16,}/g;
const jumps = (text: string) => (text.match(/[a-z](?=[A-Z0-9])|[0-9](?=[A-Za-z])|[A-Z](?=[0-9])/g) ?? []).length;

function weigh(part: string): number {
  const code = part.codePointAt(0)!;
  if (code < 128) {
    if (/^\s/.test(part)) return part === " " ? 0 : 0.6 + part.length / 60;
    if (code >= 48 && code <= 57) return Math.ceil(part.length / 3);
    if (/^[a-z]/i.test(part)) {
      // 一眼不像单词的（密文、哈希、缩写）按更碎的算。
      if (part.length > 2 && !/[aeiouy]/i.test(part)) return part.length / 2;
      return part.length <= 2 ? 0.85 : part.length <= 8 ? 1.05 : part.length / 6;
    }
    // 连着一样的符号会并成一个，换着来的几乎一个算一个。
    return new Set(part).size === 1 ? Math.max(0.9, part.length / 8) : part.length * 0.8;
  }
  if (code >= 0x3400 && code <= 0x9fff) return common.has(part) ? 0.85 : 2.4;
  if (code >= 0x3040 && code <= 0x30ff || code >= 0xac00 && code <= 0xd7af) return 0.9;
  if (code >= 0x0400 && code <= 0x04ff) return 0.4;
  if (code >= 0x3000 && code <= 0x303f || code >= 0xff00 && code <= 0xffef) return 1;
  return code > 0xffff ? 3 : 1.5;
}

/** 同一段字反复量：每次请求模型都要把整段对话量一遍。只记长的，总量有上限。 */
const seen = new Map<string, number>();
let held = 0;
const KEEP = 4_000_000;

export function countText(text: string): number {
  if (!text) return 0;
  const known = seen.get(text);
  if (known !== undefined) return known;
  let sum = 0;
  const plain = text.replace(DENSE, run => {
    if (jumps(run) < run.length * 0.2) return run;
    sum += run.length * 0.72;
    return " ";
  });
  for (const [part] of plain.matchAll(PART)) sum += weigh(part);
  const total = Math.ceil(sum);
  if (text.length > 200 && text.length < KEEP / 4) {
    seen.set(text, total);
    held += text.length;
    for (const old of seen.keys()) { if (held <= KEEP) break; seen.delete(old); held -= old.length; }
  }
  return total;
}

/** 图片的算法各家不同，也看不到，按见过的最贵的算。 */
export const bound: Counter = { id: "bound-1", text: countText, image: 4_000 };

/** 从头留这么多，剩下的不要。不会切在一个字中间。 */
export function headOf(text: string, max: number): string {
  if (countText(text) <= max) return text;
  let low = 0, high = text.length;
  while (low < high) {
    const middle = (low + high + 1) >> 1;
    if (countText(text.slice(0, middle)) <= max) low = middle; else high = middle - 1;
  }
  const cut = text.slice(0, low);
  return /[\ud800-\udbff]$/.test(cut) ? cut.slice(0, -1) : cut;
}

/** 头一行说明这是什么，一直留着；下面的从最近的往前留。 */
export function recentLines(text: string, max: number): string {
  if (countText(text) <= max) return text;
  const at = text.indexOf("\n");
  if (at < 0) return headOf(text, max);
  const title = headOf(text.slice(0, at), max), rest = tailOf(text.slice(at + 1), max - countText(title) - 1);
  return rest ? `${title}\n${rest}` : title;
}

/** 从尾巴留这么多。 */
export function tailOf(text: string, max: number): string {
  if (countText(text) <= max) return text;
  let low = 0, high = text.length;
  while (low < high) {
    const middle = (low + high + 1) >> 1;
    if (countText(text.slice(text.length - middle)) <= max) low = middle; else high = middle - 1;
  }
  const cut = low ? text.slice(text.length - low) : "";
  return /^[\udc00-\udfff]/.test(cut) ? cut.slice(1) : cut;
}
