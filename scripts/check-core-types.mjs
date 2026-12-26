import { spawnSync } from 'node:child_process';
import { join } from 'node:path';

// 新玄武引用了老代码，单独设置 include 也会检查那些依赖。沿用后端配置，只放过其他源码的诊断。
const tsc = join(import.meta.dirname, '../backend-ts/node_modules/.bin/tsc');
const { status, stdout, error } = spawnSync(tsc, ['--noEmit', '--pretty', 'false'], {
  cwd: 'backend-ts',
  encoding: 'utf8',
  stdio: ['ignore', 'pipe', 'inherit'],
});
if (error) throw error;

if (status !== 0) {
  // 后续缩进行和首行一起保留。配置错误、异常退出和无法识别的输出都不能算通过。
  const diagnostics = stdout.trimEnd().split(/\r?\n(?=\S)/);
  const failures = diagnostics.filter(message => !/^(?:src\/(?!core\/)|plugins\/).+\(\d+,\d+\): error TS\d+:/.test(message));
  if (failures.length || (status !== 1 && status !== 2)) {
    console.error(failures.join('\n') || `tsc 检查未完成，退出码 ${status}`);
    process.exitCode = 1;
  }
}
