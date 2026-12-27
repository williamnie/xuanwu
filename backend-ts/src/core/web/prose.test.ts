import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";
import { prose } from "./dom.ts";

// 两端用同一段原文。只记录生成的节点和属性，布局另用浏览器检查。
class Element {
  children: Array<string | Element> = [];
  attrs: Record<string, string> = {};
  constructor(public localName: string) {}
  append(...kids: Array<string | Element>) { this.children.push(...kids); }
  setAttribute(key: string, value: string) { this.attrs[key] = value; }
  get textContent(): string { return this.children.map(child => typeof child === "string" ? child : child.textContent).join(""); }
  find(name: string): Element[] {
    return this.children.flatMap(child => typeof child === "string" ? [] : [...(child.localName === name ? [child] : []), ...child.find(name)]);
  }
}
const document = { createElement: (name: string) => new Element(name) };
function web(text: string) {
  const previous = Object.getOwnPropertyDescriptor(globalThis, "document");
  Object.defineProperty(globalThis, "document", { value: document, configurable: true });
  try { return prose(text) as unknown as Element; }
  finally {
    if (previous) Object.defineProperty(globalThis, "document", previous);
    else Reflect.deleteProperty(globalThis, "document");
  }
}
function pet(text: string) {
  const read = (name: string) => readFileSync(new URL("../../../../desktop/pet/web/" + name, import.meta.url), "utf8");
  const root = new Element("div");
  const context = { document, root, text };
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
    expect(box.find("table")).toHaveLength(0);
    expect(box.find("pre")[0].textContent).toContain("**原文**");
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
