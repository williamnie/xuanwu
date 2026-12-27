import { expect, test } from "bun:test";

test("前台页面上只报告标题和操作按钮都已露出的卡，弹窗遮挡、滚出画面和重绘时不报告", async () => {
  const { canReportCard } = await import("./homeRows.ts");
  let modal = false, covered = false, y = 10;
  const doc = { visibilityState: "visible", querySelector: () => modal ? {} : null,
    elementFromPoint: (_x: number, top: number) => top < 0 || top > 600 ? null : top < 30 ? title : covered ? {} : action };
  const rect = (top: number) => ({ left: 12, top, width: 120, height: 20 });
  const title = { getBoundingClientRect: () => rect(y), contains: (node: unknown) => node === title };
  const action = { disabled: false, getBoundingClientRect: () => rect(50), contains: (node: unknown) => node === action };
  const card = { ownerDocument: doc, isConnected: true, querySelector: (q: string) => q === ".title" ? title : action };
  const shown = () => canReportCard(card as unknown as HTMLElement);
  expect(shown()).toBe(true);
  modal = true;
  expect(shown()).toBe(false);
  modal = false;
  covered = true;
  expect(shown()).toBe(false);
  covered = false;
  y = -100;
  expect(shown()).toBe(false);
  y = 10;
  doc.visibilityState = "hidden";
  expect(shown()).toBe(false);
  doc.visibilityState = "visible";
  card.isConnected = false;
  expect(shown()).toBe(false);
});

test("网页回复同一会话：回执不明原号重试，已受理后再次输入同一句必须新派", async () => {
  const { submitIntent } = await import("./reviewPanel.ts");
  const saved = new Map<string, string>();
  const storage = { getItem: (key: string) => saved.get(key) ?? null, setItem: (key: string, value: string) => { saved.set(key, value); },
    removeItem: (key: string) => { saved.delete(key); } };
  const sent: string[] = [];
  const payload = { op: "replySession", subjectKey: "session:test", version: "version", text: "继续" };
  const submit = () => submitIntent(payload.subjectKey, payload, async (id: string) => {
    sent.push(id);
    if (sent.length === 1) throw new Error("回音丢了");
    return "已受理";
  }, storage);
  await expect(submit()).rejects.toThrow("回音丢了");
  expect(await submit()).toBe("已受理");
  expect(await submit()).toBe("已受理");
  expect(sent[0]).toBe(sent[1]);
  expect(sent[1]).not.toBe(sent[2]);
  expect(saved.size).toBe(0);
});

test("长卡在小屏上无法同时露出两端，须在同一张卡上先看到标题、再滚到可点的取消按钮", async () => {
  const { canReportCard } = await import("./homeRows.ts");
  let scroll = 0;
  const rect = (y: number) => ({ left: 16, top: y - scroll, width: 100, height: 20 });
  const title = { getBoundingClientRect: () => rect(10), contains: (node: unknown) => node === title };
  const action = { disabled: false, getBoundingClientRect: () => rect(750), contains: (node: unknown) => node === action };
  const doc = { visibilityState: "visible", querySelector: () => null, documentElement: { clientHeight: 820 },
    elementFromPoint: (_x: number, y: number) => y < 0 || y > 300 ? null : y + scroll < 100 ? title : action };
  const make = () => ({ ownerDocument: doc, isConnected: true, parentElement: { clientHeight: 300 },
    querySelector: (q: string) => q === ".title" ? title : action } as unknown as HTMLElement);
  const card = make();
  expect(canReportCard(card)).toBe(false);
  scroll = 600;
  expect(canReportCard(make())).toBe(false);
  expect(canReportCard(card)).toBe(true);
});
