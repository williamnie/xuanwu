// 输入框里打 @ 点名派给谁。规则和网页（backend-ts/src/core/web/mention.ts）、手机一样，题面共用一份。
"use strict";

/** 光标前面正在打的 @。前面紧挨着字母数字的不算，那是邮箱。 */
function mentionAt(text, caret) {
  const found = /(?:^|[^A-Za-z0-9._%+-])@([\p{L}\p{N}_-]*)$/u.exec(text.slice(0, caret));
  if (!found) return null;
  const from = caret - found[1].length;
  return {
    word: found[1],
    put: (id) => ({ text: `${text.slice(0, from)}${id} ${text.slice(caret).replace(/^ /, "")}`, caret: from + id.length + 1 }),
  };
}

/** 编号、名字的开头对得上的。 */
function pickAgents(all, word) {
  const start = word.toLowerCase();
  return all.filter((one) => [one.id, one.name].some((name) => name.toLowerCase().startsWith(start)));
}
