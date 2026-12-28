import { posix } from "node:path";
import { unwrapObservedCommand } from "../../../domain/acceptance/observedCommand.ts";
import { Refused } from "../../turn.ts";
import { type Static, Type } from "typebox";
import { Value } from "typebox/value";

const id = Type.String({ minLength: 1, maxLength: 100 });
export const MAX_REQUIREMENTS = 12;
export const ChangeCheckSchema = Type.Object({
  deliveryId: id, rev: Type.Integer({ minimum: 1 }), candidateId: id, attemptId: id,
  items: Type.Array(Type.Object({
    requirementId: id, verdict: Type.Union([Type.Literal("pass"), Type.Literal("fail"), Type.Literal("unknown")]),
    refs: Type.Array(Type.Integer({ minimum: 1, maximum: Number.MAX_SAFE_INTEGER }), { maxItems: 12, uniqueItems: true }),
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
const ENTER = /^cd\s+(?:"([^"$]+)"|'([^']+)'|([^\s"'$]+))$/;

/** 去掉外面套的 shell 和每步末尾的 2>&1，按 && 拆开。cd 的目录单独记着，用来对文件名。 */
function stepsOf(command: string) {
  const plain = unwrapObservedCommand(command).replace(/\s+2>&1(?=\s*(?:&&|$))/g, "").trim();
  let dir = "";
  const runs = plain.split(/\s*&&\s*/).flatMap(step => {
    const to = ENTER.exec(step), next = to && (to[1] ?? to[2] ?? to[3]);
    if (!next) return [{ dir, step }];
    dir = /^[/~]/.test(next) ? next : posix.join(dir, next);
    return [];
  });
  return { plain: plain.replace(/\s+/g, " "), runs };
}

/** 命令退出码证明执行完成，只有确系验证命令的回执可以作为通过依据。用 && 连着的，每一步都得是检查。 */
export function testCommand(command: string): boolean {
  if (command.length >= 4000) return false;
  const { runs } = stepsOf(command);
  return runs.length > 0 && runs.every(({ step }) => CHECK.test(step) && !NOT_RUN.test(step) && !/[#<>;&|\x60\n]|\$\(/.test(step));
}

export function reviewNeeded(task: string, paths: string[]): boolean {
  return paths.length > 20 || /(?:复查|独立评审|登录|权限|密钥|关口|资金|付款|迁移|备份|外部接口)/.test(task)
    || paths.some(path => /(?:^|[/_.-])(?:auth|security|payment|secrets?|gate|migrations?|backup|deploy|api)(?:[/_.-]|$)/i.test(path));
}

type RecordOfCheck = { id: number; command: string; exitCode: number | null; coversCandidate: boolean };

function testFiles(text: string) {
  const names = text.match(/(?:[\w.-]+\/)*(?:[\w.-]+\.(?:test|spec)\.[cm]?[jt]sx?|(?:test_[\w.-]+|[\w.-]+_test)\.(?:py|go|dart))\b/g) ?? [];
  return [...new Set(names.map(name => name.replace(/^\.\//, "")))];
}

export function checkCoverage(requirements: { id: string; text: string }[], records: RecordOfCheck[], items: ChangeCheck["items"]) {
  const groups: string[][] = [];
  const named = new Set<string>();
  const evidence = new Map(records.map(one => [one.id, one]));
  for (const item of items) {
    if (item.refs.some(ref => !evidence.has(ref))) throw new Refused("这条证据不属于当前待验版本");
    if (item.verdict !== "pass") continue;
    const passes = item.refs.map(ref => evidence.get(ref)!).filter(one => one.exitCode === 0 && testCommand(one.command));
    if (!passes.length) {
      throw new Refused("没有这版检查命令通过的退出码，不能填通过");
    }
    if (!passes.some(one => one.coversCandidate)) throw new Refused("测试通过时看到的不是待交付版本，不能填通过");
    const requirement = requirements.find(one => one.id === item.requirementId)!;
    const targets = testFiles(requirement.text);
    const covered = passes.filter(one => one.coversCandidate);
    const commands = covered.map(one => stepsOf(one.command).plain);
    if (!targets.length) groups.push(commands);
    for (const target of targets) {
      const runs = commands.filter(command => stepsOf(command).runs.some(({ dir, step }) => step.split(" ").some(arg => {
        const path = arg.replace(/^(['"])(.*)\1$/, "$2").replace(/^\.\//, ""), full = posix.join(dir, path);
        return path === target && !dir || full === target || (!target.includes("/") || /^[/~]/.test(full)) && full.endsWith("/" + target);
      })));
      if (!runs.length) throw new Refused("没有对应的测试回执：" + target);
      for (const run of runs) named.add(run);
    }
    if (/真机|人工确认|客户确认|线上复测/.test(requirement.text)) throw new Refused("这条要求要本人或指定环境确认，不能用命令结果代替");
  }
  // 明确点名的多个文件可以一起跑。其他要求逐项匹配独立命令，避免受引用顺序影响。
  const chosen = new Map<string, number>();
  function match(index: number, seen: Set<string>): boolean {
    for (const command of groups[index]) {
      if (named.has(command) || seen.has(command)) continue;
      seen.add(command);
      const previous = chosen.get(command);
      if (previous === undefined || match(previous, seen)) {
        chosen.set(command, index);
        return true;
      }
    }
    return false;
  }
  if (!groups.every((_, index) => match(index, new Set()))) {
    throw new Refused("同一份测试回执不能重复证明不同要求，请补充对应的检查");
  }
  return evidence;
}
