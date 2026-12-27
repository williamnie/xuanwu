"use strict";

// 桌宠离线内嵌这两个脚本，网页由 Bun 打包同一份。只取 Marked 的词法结果，绝不把消息当 HTML。
const markdownLexer = (typeof module === "undefined" ? globalThis.marked : require("./vendor/marked.umd.js")).lexer;

function renderMarkdown(root, text, pet = false) {
  function add(parent, name, attrs = {}) {
    const node = document.createElement(name);
    for (const [key, value] of Object.entries(attrs)) node.setAttribute(key, String(value));
    parent.append(node);
    return node;
  }
  function link(parent, token) {
    // 裸网址后常紧跟中文标点，显式写出的链接则保留完整地址。
    const href = token.raw === token.href ? token.href.split(/[，。；）！？、]/, 1)[0] : token.href;
    if (!/^https?:\/\//i.test(href) || !URL.canParse(href)) {
      parent.append(token.raw);
      return;
    }
    const a = add(parent, "a", pet
      ? { href: "#", "data-href": href, title: href }
      : { href, target: "_blank", rel: "noopener noreferrer", title: href });
    if (href === token.href) draw(a, token.tokens);
    else {
      a.append(href);
      parent.append(token.href.slice(href.length));
    }
  }
  function table(parent, token) {
    const table = add(add(parent, "div", { class: "md-table" }), "table");
    const head = add(add(table, "thead"), "tr");
    const labels = token.header.map(cell => {
      const th = add(head, "th", { scope: "col" });
      draw(th, cell.tokens);
      return th.textContent;
    });
    const body = add(table, "tbody");
    for (const cells of token.rows) {
      const tr = add(body, "tr");
      cells.forEach((cell, i) => {
        const td = add(tr, "td", { "data-label": labels[i] });
        if (cell.align) td.setAttribute("data-align", cell.align);
        draw(add(td, "span"), cell.tokens);
      });
    }
  }
  // 聊天里常只换一行就起下一段。兼容中文的“1、 ”编号，只处理正文，代码不变。
  function paragraph(parent, tokens) {
    let start = 0, list;
    for (let i = 0; i <= tokens.length; i++) {
      if (i < tokens.length && tokens[i].type !== "br") continue;
      const line = tokens.slice(start, i);
      start = i + 1;
      const first = line[0];
      const item = first?.type === "text" && /^\s*(\d+)、\s+/.exec(first.text);
      if (item) {
        list ??= add(parent, "ol", { start: item[1] });
        line[0] = { ...first, text: first.text.slice(item[0].length) };
        draw(add(list, "li"), line);
      } else {
        list = undefined;
        draw(add(parent, "p"), line);
      }
    }
  }
  function draw(parent, tokens) {
    for (const token of tokens) {
      switch (token.type) {
        case "space": case "def": break;
        case "heading": draw(add(parent, "h" + token.depth), token.tokens); break;
        case "paragraph": paragraph(parent, token.tokens); break;
        case "blockquote": case "strong": case "em": case "del":
          draw(add(parent, token.type), token.tokens);
          break;
        case "br": case "hr": add(parent, token.type); break;
        case "codespan": add(parent, "code").append(token.text); break;
        case "code": add(parent, "pre", { class: pet ? "md-pre" : "lab-code lab-code--lines" }).append(token.text); break;
        case "link": link(parent, token); break;
        case "table": table(parent, token); break;
        case "list": {
          const list = token.ordered ? add(parent, "ol", { start: token.start }) : add(parent, "ul");
          for (const item of token.items) draw(add(list, "li"), item.tokens);
          break;
        }
        case "checkbox":
          add(parent, "input", { type: "checkbox", disabled: "", ...(token.checked ? { checked: "" } : {}) });
          break;
        case "text":
          if (token.tokens) draw(parent, token.tokens);
          else parent.append(token.text);
          break;
        case "html":
          if (/^<br\s*\/?>$/i.test(token.raw)) add(parent, "br");
          else parent.append(token.raw);
          break;
        default: parent.append(token.raw); // 外部图片等只显示文字，不自动联网。
      }
    }
  }
  const source = String(text ?? "");
  try {
    draw(root, markdownLexer(source, { gfm: true, breaks: true }));
  } catch {
    // 极深嵌套等解析异常不能让整页消息消失。
    root.replaceChildren(source);
  }
}

if (typeof module !== "undefined") module.exports = { renderMarkdown };
