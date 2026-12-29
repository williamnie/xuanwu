/** 代码 AI 干完活最后那几行：怎么要求它写，写回来怎么认。 */
export const LAST_LINE = "最后一行单独写“提交：”加提交号，有几个写几个；没提交就写“没提交：”加原因。";

export interface Reported {
  ids: string[];
  /** 是它单独写的那一行报的，不是从话里找出来的。 */
  claimed: boolean;
  /** 它说没提交的原因。 */
  none?: string;
}
const HEX = /\b[0-9a-f]{7,64}\b/g;

/** 它报的提交号。没单独写那一行，就从整段话里找，找出来的不算它报的。 */
export function reported(said: string): Reported {
  const lines = said.split("\n").map(line => line.replace(/^[\s>#*_`-]+|[\s*_`]+$/g, ""));
  // 冒号后面空着，就是写在底下那几行了。
  const below = (i: number) => {
    const from = lines.findIndex((line, at) => at > i && line), to = lines.findIndex((line, at) => at > from && !line);
    return from < 0 ? "" : lines.slice(from, to < 0 ? undefined : to).join(" ");
  };
  const after = (title: string) => lines.flatMap((line, i) => new RegExp(`^${title}[*_\`\\s]*[:：]`).test(line) ? [line.replace(/^[^:：]*[:：][\s*_`]*/, "") || below(i)] : []);
  const named = after("提交"), kept = after("没提交").at(-1);
  const ids = [...new Set((named.length ? named.join(" ") : kept === undefined ? said : "").toLowerCase().match(HEX) ?? [])];
  const claimed = named.length > 0 && ids.length > 0;
  const none = kept ?? (named.length && !ids.length ? named.join(" ") : undefined);
  return { ids, claimed, ...(none === undefined ? {} : { none: none || "没说原因" }) };
}

/** 太长就掐中间：开头说改了什么，最后一行是提交号，两头都得留。 */
export const trimmed = (text: string, most = 4000) => text.length <= most ? text : `${text.slice(0, most - 1010)}\n……\n${text.slice(-1000)}`;

// 文件名可以带换行，不能让它另起一行变成提示或提交记录。
export const showPath = (path: string) => /[\r\n]/.test(path) ? JSON.stringify(path) : path;
/** 列几个名字，多了只说一共几个。 */
export const listed = (names: string[], total = names.length, most = 10) => names.slice(0, most).map(showPath).join("、") + (total > Math.min(most, names.length) ? ` 等 ${total} 个` : "");
