// TD-9 第 4.1 节：从本机 Codex、Claude Code 的记忆目录切出候选（只读，不写回）。
// 解析规则移植自朱雀 src/memory-import.ts，kind 映射按 TD-9 改成玄武的 kind。
//
// Codex（openai/codex memories consolidation 模板）：
// - memory_summary.md：首行 v1，## User Profile / User preferences / General Tips / What's in Memory
// - MEMORY.md：# Task Group: … 分块，applies_to: cwd=…；块里 ## Task n（路由用，丢弃）、
//   ## User preferences、## Reusable knowledge、## Failures and how to do differently
// - rollout_summaries/*.md：每个文件一条情景记忆
// - skills/ 不在这里导入，走 TD-8 的技能导入。
// Claude Code：~/.claude/projects/<路径把 / 换成 ->/memory/*.md，一个文件一条，读 frontmatter 的 type（或 metadata.type）；MEMORY.md 是索引，不导。
import { existsSync, lstatSync, readdirSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { basename, join } from "node:path";
import { bt } from "../../i18n/text.ts";

export const MEMORY_IMPORT_ORIGINS = ["codex", "claude_code"] as const;
export type MemoryImportOrigin = (typeof MEMORY_IMPORT_ORIGINS)[number];

/** TD-9 4.3：导入能用的 kind = 现有 7 种 + person_fact / project_fact / episode。 */
export const MEMORY_IMPORT_KINDS = [
  "user_preference", "project_preference", "decision", "debugging_pattern", "resolution", "workflow", "constraint",
  "person_fact", "project_fact", "episode"
] as const;
export type MemoryImportKind = (typeof MEMORY_IMPORT_KINDS)[number];

export function isMemoryImportKind(kind: string): kind is MemoryImportKind {
  return (MEMORY_IMPORT_KINDS as readonly string[]).includes(kind);
}

/** 从源文件里切出来的一条。 */
export type RawMemoryCandidate = {
  /** 源文件的绝对路径。 */
  file: string;
  /** 给人看的段落：偏好 / 知识 / 教训 / 用户画像 / 通用技巧 / 历史任务 …，带 Task Group 或名字。 */
  section: string;
  /** 适用的工作目录（Codex 的 applies_to cwd、Claude Code 的项目目录）。 */
  project: string;
  kind: MemoryImportKind;
  content: string;
};

export type MemoryImportSourceResult = {
  origin: MemoryImportOrigin;
  root: string;
  exists: boolean;
  /** 读不了的文件和原因。 */
  errors: string[];
  items: RawMemoryCandidate[];
};

export type MemoryImportSourceOptions = {
  /** 用户目录，默认 os.homedir()。 */
  home?: string;
  /** Codex 主目录；默认 $CODEX_HOME，给了 home 时为 <home>/.codex。 */
  codexHome?: string;
};

const FILE_MAX_BYTES = 1024 * 1024;
const ROLLOUTS_MAX = 500;
const CONTENT_MAX_CHARS = 4000;

const clip = (text: string) => (text.length <= CONTENT_MAX_CHARS ? text : `${text.slice(0, CONTENT_MAX_CHARS - 1)}…`);
const labelled = (section: string, group: string) => (group ? `${section} · ${group}` : section);

/** 按某一级标题切段，代码块里的 # 不算；第一个标题之前的行标题为空串。 */
function splitHeadings(lines: string[], level: number): { heading: string; lines: string[] }[] {
  const prefix = `${"#".repeat(level)} `;
  const parts: { heading: string; lines: string[] }[] = [{ heading: "", lines: [] }];
  let fenced = false;
  for (const line of lines) {
    if (line.trimStart().startsWith("```")) fenced = !fenced;
    if (!fenced && line.startsWith(prefix)) parts.push({ heading: line.slice(prefix.length).trim(), lines: [] });
    else parts.at(-1)!.lines.push(line);
  }
  return parts;
}

/** 顶层的 - / * 列表项，缩进的续行并进去；去掉 [Task 1] 这类块内引用。 */
export function markdownBullets(lines: string[]): string[] {
  const items: string[] = [];
  let current: string[] | null = null;
  const flush = () => {
    if (current !== null) {
      const text = current.join("\n").replace(/\s*\[Task \d+\]/g, "").trim();
      if (text !== "") items.push(text);
    }
    current = null;
  };
  for (const line of lines) {
    if (/^[-*] /.test(line)) {
      flush();
      current = [line.slice(2)];
    } else if (current !== null && /^\s+\S/.test(line)) {
      current.push(line.trim());
    } else if (line.trim() === "" || line.startsWith("#")) {
      flush();
    }
  }
  flush();
  return items;
}

type SectionSpec = { section: string; kind: MemoryImportKind; whole?: boolean };

const SUMMARY_SECTIONS: Record<string, SectionSpec | null> = {
  "user profile": { section: "用户画像", kind: "user_preference", whole: true },
  "user preferences": { section: "偏好", kind: "user_preference" },
  "general tips": { section: "通用技巧", kind: "workflow" },
  "what's in memory": null
};

const GROUP_SECTIONS: Record<string, SectionSpec> = {
  "user preferences": { section: "偏好", kind: "user_preference" },
  "reusable knowledge": { section: "知识", kind: "workflow" },
  "failures and how to do differently": { section: "教训", kind: "workflow" }
};

/** Codex memory_summary.md：按 ## 小节切条目；未知小节按偏好之外的建议（workflow）处理。 */
export function parseCodexSummary(text: string, file: string): RawMemoryCandidate[] {
  const lines = text.split(/\r?\n/);
  if (lines[0]?.trim() === "v1") lines.shift();
  const out: RawMemoryCandidate[] = [];
  for (const part of splitHeadings(lines, 2)) {
    if (part.heading === "") continue;
    const spec = SUMMARY_SECTIONS[part.heading.toLowerCase()];
    if (spec === null) continue;
    const section = spec?.section ?? part.heading;
    const kind = spec?.kind ?? "workflow";
    if (spec?.whole) {
      const body = part.lines.join("\n").trim();
      if (body !== "") out.push({ file, section, project: "", kind, content: clip(body) });
      continue;
    }
    for (const item of markdownBullets(part.lines)) out.push({ file, section, project: "", kind, content: clip(item) });
  }
  return out;
}

/** Codex MEMORY.md：按 # Task Group 分块，applies_to: cwd= 定项目；## Task n 丢弃。 */
export function parseCodexHandbook(text: string, file: string): RawMemoryCandidate[] {
  const out: RawMemoryCandidate[] = [];
  for (const block of splitHeadings(text.split(/\r?\n/), 1)) {
    const match = /^Task Group:\s*(.+)$/i.exec(block.heading);
    if (match === null) continue;
    const group = match[1]!.trim();
    const appliesTo = block.lines.find((line) => /^applies_to:/i.test(line.trim())) ?? "";
    const cwd = /cwd=([^;\n]+)/.exec(appliesTo)?.[1]?.trim() ?? "";
    for (const part of splitHeadings(block.lines, 2)) {
      const spec = GROUP_SECTIONS[part.heading.toLowerCase()];
      if (spec === undefined) continue;
      for (const item of markdownBullets(part.lines)) {
        out.push({ file, section: labelled(spec.section, group), project: cwd, kind: spec.kind, content: clip(item) });
      }
    }
  }
  return out;
}

/** Codex rollout_summaries/*.md：每个文件一条 episode。 */
export function parseCodexRollout(text: string, file: string): RawMemoryCandidate | null {
  const body = text.trim();
  if (body === "") return null;
  const title = /^#+\s+(.+)$/m.exec(body)?.[1]?.trim() ?? basename(file, ".md");
  const cwd = /\bcwd\s*[:=]\s*`?([^\s`,;)]+)/.exec(body)?.[1] ?? "";
  return { file, section: labelled("历史任务", title), project: cwd, kind: "episode", content: clip(body) };
}

const CLAUDE_TYPES: Record<string, SectionSpec> = {
  user: { section: "用户画像", kind: "user_preference" },
  feedback: { section: "反馈", kind: "workflow" },
  project: { section: "项目", kind: "decision" },
  reference: { section: "参考", kind: "project_fact" }
};

/** 只认开头 --- … --- 的 YAML 头；头坏了整段当正文。 */
function splitFrontmatter(text: string): { frontmatter: Record<string, unknown>; body: string } {
  const normalized = text.replace(/^﻿/, "");
  const match = /^---\r?\n([\s\S]*?)\r?\n---[ \t]*(?:\r?\n|$)/.exec(normalized);
  if (!match) return { frontmatter: {}, body: normalized };
  try {
    const parsed: unknown = Bun.YAML.parse(match[1]!);
    const frontmatter = parsed && typeof parsed === "object" && !Array.isArray(parsed) ? parsed as Record<string, unknown> : {};
    return { frontmatter, body: normalized.slice(match[0].length) };
  } catch {
    return { frontmatter: {}, body: normalized };
  }
}

/** Claude Code 的一条记忆文件；未知 type 归到"笔记"，kind 给 project_fact，导入时可改。 */
export function parseClaudeMemory(text: string, file: string, project: string): RawMemoryCandidate | null {
  const { frontmatter, body } = splitFrontmatter(text);
  const metadata = frontmatter.metadata && typeof frontmatter.metadata === "object" ? frontmatter.metadata as Record<string, unknown> : {};
  const type = String(metadata.type ?? frontmatter.type ?? "").trim().toLowerCase();
  const spec = CLAUDE_TYPES[type] ?? { section: "笔记", kind: "project_fact" as const };
  const description = typeof frontmatter.description === "string" ? frontmatter.description.trim() : "";
  const content = body.trim() || description;
  if (content === "") return null;
  const name = typeof frontmatter.name === "string" && frontmatter.name.trim() !== "" ? frontmatter.name.trim() : basename(file, ".md");
  return { file, section: labelled(spec.section, name), project, kind: spec.kind, content: clip(content) };
}

/**
 * 把 Claude 的项目目录名还原成路径：-home-me-my-app 可能是 /home/me/my-app 也可能是 /home/me/my/app，
 * 按本机真实存在的目录去猜；猜不出来就把 - 都当 /。
 */
export function claudeProjectPath(dir: string, exists: (path: string) => boolean = existsSync): string {
  const parts = dir.replace(/^-/, "").split("-");
  const walk = (index: number, prefix: string): string | null => {
    if (index === parts.length) return prefix;
    for (let end = parts.length; end > index; end--) {
      const next = `${prefix}/${parts.slice(index, end).join("-")}`;
      if (exists(next)) {
        const found = walk(end, next);
        if (found !== null) return found;
      }
    }
    return null;
  };
  return walk(0, "") ?? `/${parts.join("/")}`;
}

type FileReader = {
  items: RawMemoryCandidate[];
  errors: string[];
  take: (file: string, parse: (text: string, file: string) => RawMemoryCandidate[]) => void;
  list: (dir: string, filter: (name: string) => boolean) => string[];
};

function fileReader(root: string): FileReader {
  const items: RawMemoryCandidate[] = [];
  const errors: string[] = [];
  const failed = (path: string, cause: unknown) => {
    if ((cause as NodeJS.ErrnoException).code !== "ENOENT") errors.push(bt("b.pi.memory.memoryImportSources.9", { path, message: (cause as Error).message }));
  };
  return {
    items,
    errors,
    take(file, parse) {
      const path = join(root, file);
      try {
        const stat = lstatSync(path);
        // 符号链接、目录、超大文件不读。
        if (!stat.isFile() || stat.size > FILE_MAX_BYTES) return;
        items.push(...parse(readFileSync(path, "utf8"), path));
      } catch (cause) {
        failed(path, cause);
      }
    },
    list(dir, filter) {
      try {
        return readdirSync(join(root, dir)).filter(filter).sort();
      } catch (cause) {
        failed(join(root, dir), cause);
        return [];
      }
    }
  };
}

export function memoryImportRoots(options: MemoryImportSourceOptions = {}): Record<MemoryImportOrigin, string> {
  const home = options.home ?? homedir();
  const codexHome = options.codexHome ?? (options.home === undefined ? process.env.CODEX_HOME || join(home, ".codex") : join(home, ".codex"));
  return { codex: join(codexHome, "memories"), claude_code: join(home, ".claude", "projects") };
}

export function readCodexMemories(root: string): MemoryImportSourceResult {
  if (!existsSync(root)) return { origin: "codex", root, exists: false, errors: [], items: [] };
  const reader = fileReader(root);
  reader.take("memory_summary.md", parseCodexSummary);
  reader.take("MEMORY.md", parseCodexHandbook);
  // 最新的在前（文件名带时间），最多 ROLLOUTS_MAX 个。
  for (const name of reader.list("rollout_summaries", (name) => name.endsWith(".md")).reverse().slice(0, ROLLOUTS_MAX)) {
    reader.take(join("rollout_summaries", name), (text, file) => {
      const item = parseCodexRollout(text, file);
      return item ? [item] : [];
    });
  }
  return { origin: "codex", root, exists: true, errors: reader.errors, items: reader.items };
}

export function readClaudeCodeMemories(root: string, exists: (path: string) => boolean = existsSync): MemoryImportSourceResult {
  if (!existsSync(root)) return { origin: "claude_code", root, exists: false, errors: [], items: [] };
  const reader = fileReader(root);
  for (const dir of reader.list("", (name) => !name.startsWith("."))) {
    const names = reader.list(join(dir, "memory"), (name) => name.endsWith(".md") && name !== "MEMORY.md");
    if (names.length === 0) continue;
    const project = claudeProjectPath(dir, exists);
    for (const name of names) {
      reader.take(join(dir, "memory", name), (text, file) => {
        const item = parseClaudeMemory(text, file, project);
        return item ? [item] : [];
      });
    }
  }
  return { origin: "claude_code", root, exists: true, errors: reader.errors, items: reader.items };
}

export function readMemoryImportSources(options: MemoryImportSourceOptions = {}): MemoryImportSourceResult[] {
  const roots = memoryImportRoots(options);
  return [readCodexMemories(roots.codex), readClaudeCodeMemories(roots.claude_code)];
}
