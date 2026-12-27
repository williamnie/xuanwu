import { type Static, Type } from "typebox";
import { Value } from "typebox/value";

const id = Type.String({ minLength: 1, maxLength: 100 });
export const ChangeCheckSchema = Type.Object({
  deliveryId: id, rev: Type.Integer({ minimum: 1 }), candidateId: id, attemptId: id,
  items: Type.Array(Type.Object({
    requirementId: id, verdict: Type.Union([Type.Literal("pass"), Type.Literal("fail"), Type.Literal("unknown")]),
    refs: Type.Array(Type.Integer({ minimum: 1, maximum: Number.MAX_SAFE_INTEGER }), { maxItems: 12, uniqueItems: true }),
    reason: Type.String({ minLength: 1, maxLength: 500 }),
  }, { additionalProperties: false }), { minItems: 1, maxItems: 12 }),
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

/** 命令退出码证明执行完成，只有确系验证命令的回执可以作为通过依据。 */
export const testCommand = (command: string): boolean =>
  /^(?:bun\s+test|node\s+--test|(?:npm|pnpm|yarn)\s+(?:run\s+)?(?:test|lint|typecheck)|pytest|python3?\s+-m\s+(?:pytest|unittest)|go\s+test|cargo\s+test|flutter\s+(?:test|analyze)|make\s+test)(?:\s|$)/.test(command.trim())
  && !/[;&|\x60\n]/.test(command) && !command.includes("$(");

export function reviewNeeded(task: string, paths: string[]): boolean {
  return paths.length > 20 || /(?:复查|独立评审|登录|权限|密钥|关口|资金|付款|迁移|备份|外部接口)/.test(task)
    || paths.some(path => /(?:^|[/_.-])(?:auth|security|payment|secrets?|gate|migrations?|backup|deploy|api)(?:[/_.-]|$)/i.test(path));
}
