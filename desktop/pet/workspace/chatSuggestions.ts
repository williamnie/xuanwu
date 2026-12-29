import { ui } from "./ui.ts";
import type { Mentions } from "../../../backend-ts/src/core/web/mention.ts";
import type { State } from "../../../backend-ts/src/core/web/state.ts";
import type { ModelOption } from "./chatInput.ts";

type Symbol = "@" | "$" | "/";
type Shortcut = { from: number; symbol: Symbol; word: string };
type Recent = Pick<State["talk"][number]["files"][number], "id" | "name" | "kind">;
export interface Sources {
  mentions: Mentions;
  files: Recent[];
  skills: Pick<State["skills"][number], "name" | "when" | "off">[];
  mcp: boolean;
  models?: ModelOption[];
}
export type MentionTab = "agent" | "project";
export interface Suggestion {
  tab?: MentionTab;
  title: string;
  hint: string;
  insert?: string;
  action?: "attach" | "model" | "search";
  route?: string;
  file?: Recent;
  model?: ModelOption["choice"];
}

/** 没指定分类时优先显示可用 Agent。文件命中后可以在任一分类直接引用。 */
export function mentionRows(items: Suggestion[], preferred?: MentionTab) {
  const tab = preferred ?? items.find((item) => item.tab)?.tab ?? "agent";
  return { tab, rows: items.filter((item) => !item.tab || item.tab === tab) };
}

export function shortcutAt(text: string, caret: number): Shortcut | undefined {
  const before = text.slice(0, caret);
  const at = /(?:^|[^A-Za-z0-9._%+@-])@([\p{L}\p{N}_.-]*)$/u.exec(before);
  const skill = /(?:^|[^A-Za-z0-9_$])\$((?!\d)[\p{L}\p{N}_-]*)$/u.exec(before);
  const command = /(?:^|\s)\/(model [^\s]*|[\p{L}\p{N}_-]*)$/u.exec(before);
  const hit = at ?? skill ?? command;
  if (!hit) return;
  const word = hit[1];
  return { from: caret - word.length - 1, symbol: at ? "@" : skill ? "$" : "/", word };
}

export function suggestions({ symbol, word }: Shortcut, sources: Sources): Suggestion[] {
  const query = word.toLowerCase();
  const matches = (...names: string[]) => names.some((name) => name.toLowerCase().includes(query));
  if (symbol === "@") {
    const rows: Suggestion[] = [];
    for (const { id, name, problem } of sources.mentions.agents ?? []) {
      if (problem || !matches(id, name)) continue;
      rows.push({ tab: "agent", title: name, hint: "@" + id, insert: "@" + id });
    }
    for (const { id, aliases, note } of sources.mentions.projects ?? []) {
      if (!matches(id, ...aliases)) continue;
      rows.push({ tab: "project", title: id, hint: note, insert: "@" + id });
    }
    if (!query) return rows;
    if (matches("文件", "file")) rows.push({ title: ui("选择本机文件", "Choose local file"), hint: ui("添加为附件", "Attach file"), action: "attach" });
    for (const file of sources.files) {
      if (matches(file.name)) rows.push({ title: file.name, hint: ui("最近的附件", "Recent attachment"), file });
    }
    return rows;
  }
  if (symbol === "/" && query.startsWith("model ")) {
    const filter = query.slice(6);
    return (sources.models ?? [])
      .filter((o) => !o.disabled && !o.selected && o.label.toLowerCase().includes(filter))
      .map((o) => ({ title: o.label, hint: ui("切换主脑", "Change main model"), model: o.choice }));
  }
  const skills = sources.skills
    .filter((skill) => !skill.off && matches(skill.name, skill.when))
    .map(({ name, when }) => ({ title: "$" + name, hint: when, insert: "$" + name }));
  if (symbol === "$") return skills;
  const commands: Suggestion[] = [
    { title: "/model", hint: ui("切换主脑模型", "Change main model"), action: "model" },
    { title: "/plan", hint: ui("先做计划", "Plan first"), insert: ui("请先给出计划，等我确认后再执行。", "Propose a plan first and wait for my confirmation.") },
    { title: "/review", hint: ui("审查代码", "Review code"), insert: ui("请审查代码，列出问题和建议，先不要修改。", "Review the code and list issues and suggestions. Do not edit yet.") },
    { title: "/skills", hint: ui("选择技能", "Choose a skill"), insert: "$" },
    { title: "/search", hint: ui("搜索项目、任务和对话", "Search projects, tasks, sessions and chat"), action: "search" },
    { title: "/usage", hint: ui("查看用量", "View usage"), route: "settings/usage" },
    { title: "/memories", hint: ui("管理记忆", "Manage memory"), route: "settings/memory" },
    { title: "/pet", hint: ui("桌宠设置", "Desktop pet settings"), route: "pet" },
  ];
  if (sources.mcp) commands.push({ title: "/mcp", hint: ui("查看 MCP 服务", "View MCP servers"), route: "settings/mcp" });
  return [...commands.filter((cmd) => matches(cmd.title, cmd.hint)), ...skills];
}
