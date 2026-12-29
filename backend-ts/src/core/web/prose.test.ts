import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";
import { t } from "./i18n.ts";
import { prose } from "./dom.ts";
import { batches, canFold, transcript } from "./talk.ts";

// 两端用同一段原文。只记录生成的节点和属性，布局另用浏览器检查。
class Element {
  children: Array<string | Element> = [];
  attrs: Record<string, string> = {};
  className = "";
  hidden = false;
  open = false;
  onclick?: () => void;
  constructor(public localName: string) {}
  prepend(child: Element) { this.children.unshift(child); }
  set textContent(value: string) { this.children = [value]; }
  append(...kids: Array<string | Element>) { this.children.push(...kids); }
  setAttribute(key: string, value: string) { this.attrs[key] = value; }
  get textContent(): string { return this.children.map(child => typeof child === "string" ? child : child.textContent).join(""); }
  find(name: string): Element[] {
    return this.children.flatMap(child => typeof child === "string" ? [] : [...(child.localName === name ? [child] : []), ...child.find(name)]);
  }
}
const document = {
  createElement: (name: string) => new Element(name),
  createElementNS: (_ns: string, name: string) => new Element(name),
};
function withDocument<T>(draw: () => T): T {
  const previous = Object.getOwnPropertyDescriptor(globalThis, "document");
  Object.defineProperty(globalThis, "document", { value: document, configurable: true });
  try { return draw(); }
  finally {
    if (previous) Object.defineProperty(globalThis, "document", previous);
    else Reflect.deleteProperty(globalThis, "document");
  }
}
function web(text: string) {
  return withDocument(() => prose(text)) as unknown as Element;
}
function pet(text: string) {
  const read = (name: string) => readFileSync(new URL("../../../../desktop/pet/web/" + name, import.meta.url), "utf8");
  const root = new Element("div");
  const context = { document, root, text, URL };
  for (const [, file] of read("index.html").matchAll(/<script src="([^"]+)"/g)) {
    if (file === "pet.js") break;
    runInNewContext(read(file), context);
  }
  runInNewContext("renderMarkdown(root, text, true)", context);
  return root;
}

for (const [name, render] of Object.entries({ web, pet })) {
  test(name + " 三列验收表保留列名、正文格式和转义竖线，表格前后还是段落", () => {
    const box = render("有两项。\n\n| Issue | 做什么 | 进展 |\n|---|:---|---:|\n| **#25** | 甲 \\| 乙 | 已完成 |\n| #28 | `测试` | 未验收 |\n\n请确认。");
    expect(box.find("th").map(cell => cell.textContent)).toEqual(["Issue", "做什么", "进展"]);
    const rows = box.find("tbody")[0].find("tr");
    expect(rows).toHaveLength(2);
    expect(rows[0].find("strong")[0].textContent).toBe("#25");
    expect(rows[0].find("td")[1].textContent).toBe("甲 | 乙");
    expect(rows[1].find("code")[0].textContent).toBe("测试");
    expect(rows[1].find("td")[2].attrs["data-label"]).toBe("进展");
    expect(box.find("p").map(p => p.textContent)).toEqual(["有两项。", "请确认。"]);
  });

  test(name + " 标题、引用、清单、未结束的代码块不会串在一起", () => {
    const box = render("## 验收\n> **进展**\n\n- [x] 完成\n- [ ] 待办\n\n```\n|a|b|\n|---|---|\n**原文**");
    expect(box.find("h2")[0].textContent).toBe("验收");
    expect(box.find("blockquote")[0].find("strong")[0].textContent).toBe("进展");
    expect(box.find("li")).toHaveLength(2);
    expect(box.find("input").map(el => "checked" in el.attrs)).toEqual([true, false]);
    expect(box.find("input").every(el => "disabled" in el.attrs)).toBe(true);
    expect(box.find("table")).toHaveLength(0);
    expect(box.find("pre")[0].textContent).toContain("**原文**");
  });

  test(name + " 中文序号和裸链接保留，代码块里的序号不变", () => {
    const box = render("下一步\n3、 核对 **结果**\n4、 见 https://example.org/r，稍后确认。\n\n~~~\n1、 原文\n~~~");
    expect(box.find("ol")[0].attrs.start).toBe("3");
    expect(box.find("li")).toHaveLength(2);
    expect(box.find("strong")[0].textContent).toBe("结果");
    expect(box.find("a")[0].textContent).toBe("https://example.org/r");
    expect(box.textContent).toContain("，稍后确认。");
    expect(box.find("pre")[0].textContent).toBe("1、 原文");
  });

  test(name + " 只有网页链接可以打开，不加载图片也不解释 HTML", () => {
    const box = render("[报告](https://example.org/r) [跳转](javascript:alert(1)) ![图](https://example.org/i)\n\n<img src=x onerror=alert(1)>");
    expect(box.find("img")).toHaveLength(0);
    expect(box.textContent).toContain("<img src=x");
    const links = box.find("a");
    expect(links).toHaveLength(1);
    expect(links[0].attrs[name === "pet" ? "data-href" : "href"]).toBe("https://example.org/r");
    if (name === "web") expect(links[0].attrs.rel).toContain("noreferrer");
  });
}

test("主动消息里的问题加粗后仍显示全文", () => {
  expect(canFold({ how: "proactive", id: 1, at: 0, from: "", text: "**同意验收吗？**", did: [], files: [] })).toBe(false);
});

test("连续看板汇报逐条展示，前后普通通知各自成组", () => {
  const lines = ["主动", "主动", "看板", "看板", "主动", "主动"].map((from, id) => ({
    how: "proactive" as const, id, at: id, from, text: "检查通过", did: [], files: [],
  }));
  expect(batches(lines).map(group => group.map(line => line.id))).toEqual([[0, 1], [2], [3], [4, 5]]);
});

test("看板汇报与普通回复一样显示玄武标志、署名和正文，提问不折叠", () => {
  const [article] = withDocument(() => transcript().draw([
    { id: 1, how: "proactive", at: 0, from: "看板", text: "**#32** 的修复已完成。要上线吗？", did: [], files: [] },
  ])) as unknown as Element[];
  expect(article.find("svg")[0]?.attrs.class).toBe("lab-mark");
  expect(article.find("span").find(node => node.className === "ds-role")?.textContent).toBe(t("brand"));
  expect(article.find("strong")[0].textContent).toBe("#32");
  expect(article.find("button")).toHaveLength(0);
});

test("Web 回复和主动通知的操作记录默认折叠，放在正文之后且带展开图标", () => {
  for (const how of ["reply", "proactive"] as const) {
    const [article] = withDocument(() => transcript().draw([
      { id: 1, how, at: 0, from: "", text: "同意验收吗？", did: ["核对了报告"], files: [] },
    ])) as unknown as Element[];
    const [details] = article.find("details");
    const [summary] = details.find("summary");
    expect(details.open).toBe(false);
    expect(article.children.at(-1)).toBe(details);
    expect(article.attrs["data-how"]).toBe(how);
    const role = article.find("span").find(node => node.className === "ds-role");
    expect(role?.textContent).toBe(t("brand"));
    expect(article.find("time")).toHaveLength(1);
    expect(article.textContent).toContain("核对了报告");
    expect(summary.find("svg")).toHaveLength(1);
  }
});

test("主人气泡把时间和来源收进消息头", () => {
  const [article] = withDocument(() => transcript().draw([
    { id: 1, how: "owner", at: 0, from: "手机", text: "进展如何", did: [], files: [] },
  ])) as unknown as Element[];
  const head = article.find("div").find(node => node.className === "ds-msg-head");
  expect(head).toBeTruthy();
  expect(head!.find("time")).toHaveLength(1);
  expect(head!.textContent).toContain("手机");
});

test("成组的主动通知只在展开该条后显示操作记录入口", () => {
  const [group] = withDocument(() => transcript().draw([1, 2].map(id => ({
    id, at: id, how: "proactive", from: "", text: "已记录", did: ["核对了报告"], files: [],
  })))) as unknown as Element[];
  const [first, second] = group.find("details");
  const [toggle] = group.find("button");
  expect(first.hidden).toBe(true);
  toggle.onclick!();
  expect(first.hidden).toBe(false);
  expect(second.hidden).toBe(true);
  toggle.onclick!();
  expect(first.hidden).toBe(true);
});
