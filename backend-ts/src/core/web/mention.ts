/** 光标前面正在打的 @。前面紧挨着字母数字的不算，那是邮箱。 */
export function mentionAt(text: string, caret: number): { word: string; put(id: string): { text: string; caret: number } } | undefined {
  const found = /(?:^|[^A-Za-z0-9._%+-])@([\p{L}\p{N}_-]*)$/u.exec(text.slice(0, caret));
  if (!found) return undefined;
  const from = caret - found[1].length;
  return { word: found[1], put(id) {
    const rest = text.slice(caret);
    return { text: `${text.slice(0, from)}${id} ${rest.replace(/^ /, "")}`, caret: from + id.length + 1 };
  } };
}
/** 编号、名字的开头对得上的。 */
export const pick = <T extends { id: string; name: string }>(all: T[], word: string): T[] => all.filter(one => [one.id, one.name].some(name => name.toLowerCase().startsWith(word.toLowerCase())));
