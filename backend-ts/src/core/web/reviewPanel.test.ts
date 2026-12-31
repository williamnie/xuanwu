import { expect, test } from "bun:test";
import { runInNewContext } from "node:vm";
import { zh } from "./i18n.ts";

class Element {
  children: (Element | string)[] = [];
  setAttribute() {}
  append(...kids: (Element | string)[]) { this.children.push(...kids); }
  replaceChildren(...kids: Element[]) { this.children = kids; }
  set textContent(text: string) { this.children = [text]; }
  get textContent(): string { return this.children.map(one => typeof one === "string" ? one : one.textContent).join(""); }
}

test("评审详情展示原话，不把空的结构化列表解释为没发现问题，保留旧评审", async () => {
  const mod = { exports: {} as typeof import("./reviewPanel.ts") };
  const built = await Bun.build({ entrypoints: [import.meta.dir + "/reviewPanel.ts"], target: "browser", format: "cjs" });
  const result = { oid: "a".repeat(40), base: "b".repeat(40), requirements: ["回复发件人"], unchecked: ["没有运行测试"] };
  let report: object;
  runInNewContext(await built.outputs[0].text(), {
    module: mod, exports: mod.exports, navigator: { language: "zh" }, AbortSignal,
    document: { createElement: () => new Element() },
    fetch: async () => Response.json({ row: { title: "看完了", result: { ...result, ...report } } }),
  });
  const panel = mod.exports.reviewResultPanel(() => "", () => {});
  const read = async (id: string, data: object) => {
    report = data;
    panel.show(undefined, id);
    await Bun.sleep(0);
    return panel.root.textContent!;
  };
  const text = await read("new", { text: "会漏掉第二条消息。", findings: [] });
  for (const expected of [result.oid, result.base, "回复发件人", "会漏掉第二条消息。", "没有运行测试"]) expect(text).toContain(expected);
  expect(text).not.toContain(zh.reviewNoFindings);
  expect(await read("old", { findings: [{ path: "reply.ts", line: 5, text: "会漏回" }] })).toContain("reply.ts:5 会漏回");
  expect(await read("empty", { findings: [] })).toContain(zh.reviewNoFindings);
});
