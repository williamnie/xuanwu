import { optionsOf, type Mentions } from "../../../backend-ts/src/core/web/mention.ts";
import type { State } from "../../../backend-ts/src/core/web/state.ts";

type Symbol = "@" | "$" | "/";
type Shortcut = { from: number; symbol: Symbol; word: string };
type Recent = Pick<State["talk"][number]["files"][number], "id" | "name" | "kind">;
export interface Sources {
  mentions: Mentions;
  files: Recent[];
  skills: Pick<State["skills"][number], "name" | "when" | "off">[];
  mcp: boolean;
}
export interface Suggestion {
  title: string;
  hint: string;
  insert?: string;
  action?: "attach" | "model" | "search";
  route?: string;
  file?: Recent;
  model?: string;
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
    const rows: Suggestion[] = optionsOf(sources.mentions)
      .filter((item) => matches(item.id, item.name, ...item.also))
      .map((item) => ({
        title: item.name,
        hint: item.project ? item.note : (item.off ? "暂不可用 · " : "Agent · ") + "@" + item.id,
        insert: "@" + item.id,
      }));
    if (matches("文件", "file")) rows.push({ title: "选择本机文件", hint: "添加为附件", action: "attach" });
    for (const file of sources.files) {
      if (matches(file.name)) rows.push({ title: file.name, hint: "最近的附件", file });
    }
    return rows;
  }
  const skills = sources.skills
    .filter((skill) => !skill.off && matches(skill.name, skill.when))
    .map(({ name, when }) => ({ title: "$" + name, hint: when, insert: "$" + name }));
  if (symbol === "$") return skills;
  const commands: Suggestion[] = [
    { title: "/model", hint: "切换主脑模型", action: "model" },
    { title: "/plan", hint: "先做计划", insert: "请先给出计划，等我确认后再执行。" },
    { title: "/review", hint: "审查代码", insert: "请审查代码，列出问题和建议，先不要修改。" },
    { title: "/skills", hint: "选择技能", insert: "$" },
    { title: "/search", hint: "搜索项目、任务和对话", action: "search" },
    { title: "/usage", hint: "查看用量", route: "settings/usage" },
    { title: "/memories", hint: "管理记忆", route: "settings/memory" },
    { title: "/pet", hint: "桌宠设置", route: "pet" },
  ];
  if (sources.mcp) commands.push({ title: "/mcp", hint: "查看 MCP 服务", route: "settings/mcp" });
  return [...commands.filter((cmd) => matches(cmd.title, cmd.hint)), ...skills];
}
