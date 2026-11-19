/**
 * host_shell 的「常见开发命令」：不改远端、不删东西的构建 / 测试 / 检查命令，直接执行（仍记动作审计）。
 * 用户 2026-11-19 定：只读和常见开发命令不再问；删文件、git push、部署、改系统设置仍要用户点。
 *
 * 判定同样保守：必须是单条简单命令（引号外没有 Shell 元字符），程序和子命令都在名单里，不碰凭据路径。
 * package.json 里的脚本只认 test / build / lint / typecheck / check 这几个名字；deploy、release 之类一律要批准。
 */
const SCRIPT_NAMES = new Set(["test", "build", "lint", "typecheck", "type-check", "check", "format:check", "test:unit"]);

/** 程序 → 允许的参数前缀（第一个或前两个词）。 */
const DEV_PREFIXES: Record<string, readonly (readonly string[])[]> = {
  git: [["fetch"], ["stash", "list"], ["worktree", "list"], ["tag", "--list"], ["tag", "-l"], ["blame"], ["shortlog"]],
  bun: [["test"]],
  npm: [["test"]],
  pnpm: [["test"]],
  yarn: [["test"]],
  cargo: [["test"], ["build"], ["check"], ["clippy"], ["fmt", "--check"]],
  go: [["test"], ["build"], ["vet"]],
  make: [["test"], ["build"], ["check"], ["lint"]],
  flutter: [["test"], ["analyze"]],
  dart: [["test"], ["analyze"]],
  pytest: [[]],
  swift: [["build"], ["test"]],
  tsc: [["--noEmit"]]
};
/** `<程序> run <脚本>`：只认 SCRIPT_NAMES 里的脚本名。 */
const SCRIPT_RUNNERS = new Set(["bun", "npm", "pnpm", "yarn"]);
/** `bunx tsc --noEmit`、`npx tsc --noEmit`：只认类型检查。 */
const TSC_RUNNERS = new Set(["bunx", "npx", "pnpx"]);
const FORBIDDEN_ARG = /^--?(force|delete|prune|hard|mirror|output|out|write|exec|upload|publish|push|deploy)\b/;

export function isSafeDevHostCommand(tokens: string[]): boolean {
  const [program, ...args] = tokens;
  if (!program) return false;
  if (args.some((arg) => FORBIDDEN_ARG.test(arg))) return false;
  if (SCRIPT_RUNNERS.has(program) && args[0] === "run") return args.length >= 2 && SCRIPT_NAMES.has(args[1]!);
  if (TSC_RUNNERS.has(program)) return args[0] === "tsc" && args.includes("--noEmit");
  if (program === "python" || program === "python3") return args[0] === "-m" && args[1] === "pytest";
  const prefixes = DEV_PREFIXES[program];
  if (!prefixes) return false;
  if (program === "git" && args.some((arg) => arg === "-c" || arg.startsWith("--exec") || arg.startsWith("--upload-pack"))) return false;
  return prefixes.some((prefix) => prefix.every((word, index) => args[index] === word));
}
