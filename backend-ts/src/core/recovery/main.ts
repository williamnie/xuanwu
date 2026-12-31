import { Problem } from "../backup/archive.ts";
import { inspectRecovery } from "./inspect.ts";

const args = process.argv.slice(3);
if (args.length === 4 && args[0] === "--dir" && args[1]?.trim() && args[2] === "--apply" && args[3]?.trim()) {
  try {
    const { applyPlan } = await import("./staged.ts");
    process.stdout.write(JSON.stringify(await applyPlan(args[1], args[3])) + "\n");
  } catch (error) {
    console.error(error instanceof Problem ? error.message : "恢复核对未通过。请核实库版本、来源、批准和未决回执，未开启日常服务。");
    process.exitCode = 1;
  }
} else if (args.length !== 2 || args[0] !== "--dir" || !args[1]?.trim() || args[1].startsWith("-")) {
  console.error("用法：xuanwu recover --dir 隔离副本目录。只在临时副本演练升级和核对，不启动中枢。获准后另用 --apply 本机核对文件。");
  process.exitCode = 2;
} else {
  try {
    process.stdout.write(JSON.stringify(inspectRecovery(args[1]), null, 2) + "\n");
  } catch {
    console.error("恢复演练未通过。请使用完整、静止的隔离副本并核对版本，未开启任何服务。");
    process.exitCode = 1;
  }
}
