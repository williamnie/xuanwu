// 输入框里打 @ 点名派给谁、说的是哪个项目。规则和网页（backend-ts/src/core/web/mention.ts）、手机一样，题面共用一份。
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

/** 玄武答的名单摊平：AI 在前，项目在后。老玄武没有项目这一栏。 */
function mentionOptions({ agents = [], projects = [] }) {
  return [
    ...agents.map(({ id, name, problem }) => ({ id, name, also: [], project: false, off: !!problem, note: problem ? `现在用不了：${problem}` : "" })),
    ...projects.map(({ id, aliases, note }) => ({ id, name: id, also: aliases, project: true, off: false, note: `项目，${note}` })),
  ];
}

/** 编号、名字、别名的开头对得上的。 */
function pickMentions(all, word) {
  const start = word.toLowerCase();
  return all.filter((one) => [one.id, one.name, ...one.also].some((name) => name.toLowerCase().startsWith(start)));
}
