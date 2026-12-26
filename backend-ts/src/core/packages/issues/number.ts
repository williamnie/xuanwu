/** 看板和插件都认 Issue #3、I3、#3 和纯数字。 */
export function issueNumber(text: string): number | undefined {
  const id = /^\s*(?:issue\s*#|I|#)?\s*(\d+)\s*$/i.exec(text)?.[1];
  return id ? Number(id) : undefined;
}
