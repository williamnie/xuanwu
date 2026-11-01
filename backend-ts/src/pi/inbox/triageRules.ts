/**
 * TD-1 第 8 节：分拣规则。
 *
 * 规则是用户手写的文本，存在玄武数据目录的 `inbox/triage-rules.md`，只给分拣看：
 * 可以当分拣指令，但改变不了授权、工具和输出合同。仓库里不提供任何用户的规则，默认内容只有注释示例。
 * 编译去掉 HTML 注释与标题行；原文上限 10k 字，超出拒绝保存。HTTP 编辑与审计在 S7。
 */
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { neutralize } from "./triageContext.ts";

export const TRIAGE_RULES_MAX_CHARS = 10_000;
export const TRIAGE_RULES_RELATIVE_PATH = join("inbox", "triage-rules.md");

export const DEFAULT_TRIAGE_RULES = `# 分拣规则

<!-- 写给玄武的分拣：哪些人、哪些会话的消息怎么处理。一行一条，越具体越好。
     这段注释和标题行不会给模型看。在结论上点「这是闲聊」也会往下面追加规则。
     例子：
     - 家人群里的消息只记重要的事，不回复
     - 某位同事（dingtalk 上的 user-123）爱闲聊，没提具体的事就不用管 -->
`;

export class TriageRulesTooLongError extends Error {
  constructor(length: number) {
    super(`triage rules exceed ${TRIAGE_RULES_MAX_CHARS} characters (got ${length})`);
    this.name = "TriageRulesTooLongError";
  }
}

export type TriageRulesDocument = {
  path: string;
  content: string;
  /** 文件不存在，返回的是默认内容 */
  isDefault: boolean;
  /** 编译后给模型看的文本，可能为空 */
  compiled: string;
  /** 编译结果的短哈希；为空表示没有生效的规则（进入 prompt_version） */
  hash: string;
};

export function triageRulesPath(dataDir: string): string {
  return join(dataDir, TRIAGE_RULES_RELATIVE_PATH);
}

/** 给模型看的版本：去掉 HTML 注释和标题行，压缩多余空行；块内的 `xuanwu-` 标记中和。 */
export function compileTriageRules(content: string): string {
  return neutralize(content
    .replace(/<!--[\s\S]*?-->/g, "")
    .split(/\r?\n/)
    .filter((line) => !/^#{1,6}\s/.test(line))
    .join("\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim());
}

export function triageRulesHash(compiled: string): string {
  return compiled === "" ? "" : createHash("sha256").update(compiled).digest("hex").slice(0, 8);
}

export function readTriageRules(dataDir: string): TriageRulesDocument {
  const path = triageRulesPath(dataDir);
  const isDefault = !existsSync(path);
  const content = isDefault ? DEFAULT_TRIAGE_RULES : readFileSync(path, "utf8");
  const compiled = compileTriageRules(content.slice(0, TRIAGE_RULES_MAX_CHARS));
  return { path, content, isDefault, compiled, hash: triageRulesHash(compiled) };
}

/** 保存规则原文；超过上限抛 TriageRulesTooLongError。返回保存前后的文档，供调用方记审计。 */
export function saveTriageRules(dataDir: string, content: string): { before: TriageRulesDocument; after: TriageRulesDocument } {
  if (content.length > TRIAGE_RULES_MAX_CHARS) throw new TriageRulesTooLongError(content.length);
  const before = readTriageRules(dataDir);
  const path = triageRulesPath(dataDir);
  mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
  const tmp = `${path}.${process.pid}.tmp`;
  writeFileSync(tmp, content.endsWith("\n") ? content : `${content}\n`, { mode: 0o600 });
  renameSync(tmp, path);
  return { before, after: readTriageRules(dataDir) };
}

export function resetTriageRules(dataDir: string): void {
  rmSync(triageRulesPath(dataDir), { force: true });
}

export type ChitchatRuleTarget = {
  source: string;
  /** 会话显示名；为空时用 chat_key */
  chatLabel?: string;
  chatKey?: string;
  /** 发送方 sender_key */
  sender: string;
  /** 发送方显示名 */
  senderName?: string;
};

/** 「以后这个人在这个会话的闲聊都不用管」追加的那一行（按来源 + 会话 + 发送方）。 */
export function chitchatRule(target: ChitchatRuleTarget): string {
  const chat = clean(target.chatLabel) || clean(target.chatKey);
  const name = clean(target.senderName);
  const who = name && name !== clean(target.sender) ? `${name}（${clean(target.sender)}）` : clean(target.sender);
  const where = chat ? `，会话：${chat}` : "";
  return `- ${clean(target.source)} 上 ${who}${where} 发来的闲聊、寒暄都不用回，也不用提回复草稿；对方提了具体的事照常处理`;
}

/** 追加一行；已有完全相同的行就不加。返回是否追加。 */
export function appendTriageRule(dataDir: string, line: string): boolean {
  const rule = line.replace(/\r?\n/g, " ").trim();
  if (rule === "") return false;
  const { content } = readTriageRules(dataDir);
  if (content.split(/\r?\n/).some((existing) => existing.trim() === rule)) return false;
  saveTriageRules(dataDir, `${content.replace(/\n*$/, "\n")}${rule}\n`);
  return true;
}

function clean(value: string | undefined): string {
  return (value ?? "").replace(/\s+/g, " ").trim();
}
