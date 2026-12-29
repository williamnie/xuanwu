type Choice = { text: string; disabled: boolean };
type Selection = { label: string; value: string; disabled: boolean };

export function nextChoice(rows: Choice[], active: number, step: 1 | -1) {
  let i = active < 0 && step < 0 ? 0 : active;
  for (let count = 0; count < rows.length; count++) {
    i = (i + step + rows.length) % rows.length;
    if (!rows[i].disabled) return i;
  }
  return -1;
}

export function searchChoice(rows: Choice[], active: number, prefix: string) {
  const word = prefix.toLocaleLowerCase();
  for (let i = 1; i <= rows.length; i++) {
    const at = (active + i) % rows.length;
    if (!rows[at].disabled && rows[at].text.toLocaleLowerCase().startsWith(word)) return at;
  }
  return -1;
}

export function stillCurrent(was: Selection, now?: Selection) {
  return !!now && !now.disabled && was.value === now.value && was.label === now.label;
}

type Anchor = Pick<DOMRect, "top" | "bottom" | "left" | "width">;
export function menuBounds(anchor: Anchor, viewportWidth: number, viewportHeight: number, measuredWidth: number) {
  const margin = 8, gap = 4;
  const width = Math.min(viewportWidth - 2 * margin, Math.max(anchor.width, Math.min(440, measuredWidth)));
  const left = Math.max(margin, Math.min(anchor.left, viewportWidth - width - margin));
  const below = viewportHeight - margin - gap - anchor.bottom;
  const above = anchor.top - gap - margin;
  const up = below < 240 && above > below;
  const height = Math.max(0, Math.min(320, up ? above : below));
  return { width, left, height, up, edge: up ? viewportHeight - anchor.top + gap : anchor.bottom + gap };
}
