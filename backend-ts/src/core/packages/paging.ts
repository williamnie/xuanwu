/** 从第 from 行起给一页，最多 max 个字。一行就放不下的也往后走一行，不会叫人反复读同一段。 */
export function pageLines(lines: string[], from: number, max: number, rest: string): { shown: string; note: string } {
  if (from > lines.length) return { shown: "", note: `（一共 ${lines.length} 行，没有第 ${from} 行）` };
  const text = lines.slice(from - 1).join("\n");
  if (text.length <= max) return { shown: text, note: "" };
  const shown = text.slice(0, max), passed = shown.split("\n").length - 1, whole = text[max] === "\n";
  const cut = !passed && !whole, next = from + passed + (cut || whole ? 1 : 0);
  const more = lines.slice(next - 1).some(Boolean);
  const note = [cut ? `第 ${from} 行太长，没显示完，${rest}` : "", more ? `后面还有，下次从第 ${next} 行读起` : ""].filter(Boolean).join("；");
  return { shown, note: note && `（${note}）` };
}
