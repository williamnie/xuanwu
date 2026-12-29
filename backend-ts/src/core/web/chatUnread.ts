import type { State } from "./state.ts";

type Mark = [at: number, id: number];
type Storage = Pick<globalThis.Storage, "getItem" | "setItem">;
export type Snapshot = Pick<State, "instanceId" | "chatMarks" | "talk">;
const newer = (a: Mark, b: Mark) => a[0] > b[0] || a[0] === b[0] && a[1] > b[1];
export const badgeText = (n: number) => n > 99 ? "99+" : n > 0 ? String(n) : "";

function saved(storage: Storage | undefined, key: string): Mark | undefined {
  try {
    const mark = JSON.parse((storage ?? localStorage).getItem(key) ?? "null");
    if (Array.isArray(mark) && mark.length === 2 && mark.every(Number.isSafeInteger)) return [mark[0], mark[1]];
  } catch { /* 存储不可用时，在当前窗口记住。 */ }
}

// 老中枢只有对话正文。新版把摆在按钮上的主动消息也计入。
const incoming = (s: Snapshot) => s.chatMarks ?? s.talk.filter(line => line.how !== "owner" && line.how !== "system").map((line): Mark => [line.at, line.id]);
const newest = (marks: Mark[]) => marks.reduce<Mark>((last, mark) => newer(mark, last) ? mark : last, [0, 0]);

/** 提醒和已读分开记。第一份只作起点，之后同批到达的消息只响一次。 */
export function chatArrivals(storage?: Storage) {
  let hub: string | undefined, last: Mark | undefined;
  return (s: Snapshot) => {
    const latest = newest(incoming(s));
    if (!last || hub !== s.instanceId) {
      hub = s.instanceId;
      last = latest;
      return false;
    }
    if (!newer(latest, last)) return false;
    last = latest;
    const key = "xuanwu:alerted:" + (hub ?? "local");
    const other = saved(storage, key);
    if (other && !newer(latest, other)) return false;
    try { (storage ?? localStorage).setItem(key, JSON.stringify(latest)); } catch { /* 本窗口仍可去重 */ }
    return true;
  };
}

/** 按中枢分开记。只存时间和编号，不存消息正文。先前的汇报可能今天才放出来，所以时间排在编号前面。 */
export function chatUnread(storage?: Storage) {
  const positions = new Map<string, Mark>();
  let key = "", latest: Mark = [0, 0];
  function read() {
    const before = saved(storage, key);
    if (before && newer(before, latest)) return;
    positions.set(key, latest);
    try { (storage ?? localStorage).setItem(key, JSON.stringify(latest)); } catch { /* 当前窗口仍然能用 */ }
  }
  return {
    read,
    update(s: Snapshot) {
      key = "xuanwu:last-chat:" + (s.instanceId ?? "local");
      const marks = incoming(s);
      latest = newest(marks);
      const here = positions.get(key), other = saved(storage, key);
      const cursor = other && (!here || newer(other, here)) ? other : here;
      if (!cursor) { read(); return 0; } // 初次连接不把旧历史全部标红。
      positions.set(key, cursor);
      return marks.filter(mark => newer(mark, cursor)).length;
    },
    matches: (name: string | null) => name === key,
  };
}

export function atLatest(view: { live: boolean; focused: boolean; visible: boolean; covered: boolean; height: number; remaining: number }) {
  return view.live && view.focused && view.visible && !view.covered && view.height > 0 && view.remaining < 4;
}

/** 等本次消息画完才认已读。离开窗口、回看历史和翻到上面时继续累计。 */
export function chatIndicator(root: HTMLElement, live: () => boolean, refresh: () => void, receive: (s: Snapshot, reading: () => boolean) => void) {
  const cursor = chatUnread();
  let count = 0, frame = 0;
  const reading = () => atLatest({
    live: live(), focused: document.hasFocus(), visible: !document.hidden && !root.hidden,
    covered: !!document.querySelector('dialog[open], [aria-modal="true"]'),
    height: root.clientHeight, remaining: root.scrollHeight - root.scrollTop - root.clientHeight,
  });
  function check() {
    if (!count || frame) return;
    frame = requestAnimationFrame(() => {
      frame = 0;
      if (!count || !reading()) return;
      cursor.read();
      count = 0;
      refresh();
    });
  }
  root.addEventListener("scroll", check, { passive: true });
  window.addEventListener("focus", check);
  document.addEventListener("visibilitychange", check);
  document.addEventListener("close", check, true);
  window.addEventListener("storage", event => { if (cursor.matches(event.key)) refresh(); });
  return (s: Snapshot) => { count = cursor.update(s); receive(s, reading); check(); return count; };
}
