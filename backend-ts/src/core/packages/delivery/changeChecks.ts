import { unwrapObservedCommand } from "../../../domain/acceptance/observedCommand.ts";
import { type Static, Type } from "typebox";
import { Value } from "typebox/value";
import type { HandedCommit } from "../node/handover.ts";

const id = Type.String({ minLength: 1, maxLength: 100 });
export const MAX_REQUIREMENTS = 12;
const field = Type.String({ minLength: 1, maxLength: 300, pattern: "\\S" });
const scenario = Type.Object({
  requirementId: id, cause: field, input: field, expected: field, actual: field, evidence: field,
  kind: Type.Union(["defect", "regression", "pass", "uncertain", "history", "suggestion", "interface"].map(k => Type.Literal(k))),
}, { additionalProperties: false });
export type ReviewCase = Static<typeof scenario>;
export const reviewFields = {
  cases: Type.Optional(Type.Array(scenario, { minItems: 1, maxItems: 32, description: "逐项列反例与相反样例。同一根因沿用 cause，未核实填 uncertain，缺接口填 interface。" })),
  plan: Type.Optional(Type.String({ minLength: 1, maxLength: 500, pattern: "\\S", description: "诊断后已核实的新方案，须附不同的反例证据。" })),
};
export const ChangeCheckSchema = Type.Object({
  ...reviewFields,
  review: Type.Optional(Type.Union([Type.Literal("deep"), Type.Literal("skip")], {
    description: "主脑决定这次是否另请 Codex 独立评审。需要就填 deep，不需要填 skip；原作者根据评审补做后会自动回原评审会话复核。",
  })),
  deliveryId: id, rev: Type.Integer({ minimum: 1 }), candidateId: id, attemptId: id,
  items: Type.Array(Type.Object({
    requirementId: id, verdict: Type.Union([Type.Literal("pass"), Type.Literal("fail"), Type.Literal("unknown")]),
    refs: Type.Optional(Type.Array(Type.Integer({ minimum: 1, maximum: Number.MAX_SAFE_INTEGER }), { maxItems: 40, uniqueItems: true })),
    reason: Type.String({ minLength: 1, maxLength: 500 }),
  }, { additionalProperties: false }), { minItems: 1, maxItems: MAX_REQUIREMENTS }),
}, { additionalProperties: false });
export type ChangeCheck = Static<typeof ChangeCheckSchema>;
export const isChangeCheck = (input: unknown): input is ChangeCheck => Value.Check(ChangeCheckSchema, input);

export function requirementsOf(task: string): Array<{ id: string; text: string }> {
  const section = /(?:^|\n)#+\s*验收(?:标准|要求)?\s*\n([\s\S]*?)(?=\n#+\s|$)/.exec(task)?.[1];
  const inline = /(?:^|[，；。\n])\s*验收[:：]\s*([^\n；。]+)/.exec(task)?.[1];
  const checks = (section ? section.split(/\n/).map(line => line.replace(/^\s*(?:[-*]|\d+[.)])\s+/, "").trim()).filter(Boolean)
    : inline ? [inline.trim()] : [task.trim()]);
  return checks.map((text, i) => ({ id: `r${i + 1}`, text }));
}

const RUNNER = String.raw`(?:npm|pnpm|yarn|bun)(?:\s+(?:--prefix|--cwd|--dir|--filter|-C)(?:=|\s+)[^\s-]\S*)*`;
const CHECKS = [
  String.raw`${RUNNER}\s+(?:run\s+)?(?:test|lint|typecheck|type-check)(?::[\w:-]+)?`,
  String.raw`(?:(?:bunx|npx|pnpm\s+exec|yarn)\s+)?(?:(?:vue-)?tsc|eslint|jest|vitest\s+run)`,
  String.raw`node\s+--test|pytest|python3?\s+-m\s+(?:pytest|unittest)|go\s+(?:test|vet)|cargo\s+(?:test|check|clippy)|flutter\s+(?:test|analyze)|make\s+(?:test|lint|check)`,
].join("|");
const CHECK = new RegExp(String.raw`^(?:[A-Z_][A-Z0-9_]*=[\w./:,-]*\s+)*(?:timeout\s+\d+[smh]?\s+)?(?:${CHECKS})(?:\s|$)`);
const NOT_RUN = /(?:^|\s)(?:--help|--version|--dry-run|--collect-only|--listTests|--list|--no-run|--init|--showConfig|--watch|-h)(?:\s|$)/;
const ENTER = /^cd\s+(?:"[^"$]+"|'[^']+'|[^\s"'$]+)$/;

/** 去掉外面套的 shell、每步末尾的 2>&1 和换目录，按 && 拆开。 */
const stepsOf = (command: string) => unwrapObservedCommand(command).replace(/\s+2>&1(?=\s*(?:&&|$))/g, "").trim().split(/\s*&&\s*/).filter(step => !ENTER.test(step));

/** 是不是检查命令。用 && 连着的，每一步都得是检查。 */
export function testCommand(command: string): boolean {
  if (command.length >= 4000) return false;
  const runs = stepsOf(command);
  return runs.length > 0 && runs.every(step => CHECK.test(step) && !NOT_RUN.test(step) && !/[#<>;&|\x60\n]|\$\(/.test(step));
}

const risky = (path: string) => /(?:^|[/_.-])(?:auth|security|payment|secrets?|gate|migrations?|backup|deploy|api)(?:[/_.-]|$)/i.test(path);
export function reviewNeeded(task: string, paths: string[]): boolean {
  return paths.length > 20 || /(?:复查|独立评审|登录|权限|密钥|关口|资金|付款|迁移|备份|外部接口)/.test(task) || paths.some(risky);
}
/** 复查一次最多看这么多文件，要紧的先看。图片这类看不了。 */
export const REVIEW_FILES = 32;
export function reviewFiles(commits: HandedCommit[]): string[] {
  const drawn = new Set(commits.flatMap(one => one.binary ?? [])), files = [...new Set(commits.flatMap(one => one.paths))].filter(path => !drawn.has(path));
  return files.sort((a, b) => Number(risky(b)) - Number(risky(a)));
}
