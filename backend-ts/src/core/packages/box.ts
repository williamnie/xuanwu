import { type ChildProcess, spawn, spawnSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";

export interface BoxSpec {
  /** 在哪个目录里跑。它和 rw 里的可以写，别的都不行。 */
  cwd: string; rw?: string[];
  /** 只读给它看的，[外面的路径, 里面的路径]。 */
  ro?: Array<string | [string, string]>;
  /** 排在系统目录前面找程序的地方。 */
  path?: string[];
  env?: Record<string, string>; home?: string;
  memoryMb: number; tasks: number;
  /** 起个名字，叫停以后靠它数还剩几个进程。 */
  unit?: string;
}

/**
 * 只列出给它看的，没列的它都看不到：系统程序只读，自己的目录可写，别的什么都没有，也没有网。目录里外同一个路径，它报的地址主人打得开。
 * OOMPolicy=continue：吃超内存只杀那一个。不写的话整个沙箱会记成 oom-kill，GNOME 见了就弹“设备内存快满了”，其实只是沙箱自己的上限。
 * env -i 要放在 bwrap 前面：不然里面能从 /proc/1/environ 读到我们自己的环境变量。
 */
const args = (box: BoxSpec, argv: string[]) => [
  "--user", "--scope", "--quiet", "--collect", ...(box.unit ? [`--unit=${box.unit}`] : []), "-p", `MemoryMax=${box.memoryMb}M`, "-p", "MemorySwapMax=0", "-p", "OOMPolicy=continue", "-p", `TasksMax=${box.tasks}`,
  "/usr/bin/env", "-i", "/usr/bin/bwrap",
  "--unshare-all", "--unshare-user", "--disable-userns", "--die-with-parent", "--new-session", "--cap-drop", "ALL",
  "--ro-bind", "/usr", "/usr", "--symlink", "usr/bin", "/bin", "--symlink", "usr/lib", "/lib", "--symlink", "usr/lib64", "/lib64",
  "--proc", "/proc", "--dev", "/dev", "--tmpfs", "/tmp",
  ...(box.ro ?? []).flatMap(item => typeof item === "string" ? ["--ro-bind", item, item] : ["--ro-bind", ...item]),
  ...[box.cwd, ...(box.rw ?? [])].flatMap(dir => ["--bind", dir, dir]), "--chdir", box.cwd,
  ...Object.entries({ HOME: box.home ?? box.cwd, PATH: [...(box.path ?? []), "/usr/bin", "/bin"].join(":"), LANG: "C.UTF-8", ...box.env }).flatMap(([key, value]) => ["--setenv", key, value]),
  ...argv,
];
const bus = () => { const { XDG_RUNTIME_DIR = "", DBUS_SESSION_BUS_ADDRESS = "" } = process.env; return { PATH: "/usr/bin:/bin", XDG_RUNTIME_DIR, DBUS_SESSION_BUS_ADDRESS }; };

/** 外层一死，里面的 1 号进程跟着死，整个隔离环境的进程都没了。 */
export const startBox = (box: BoxSpec, argv: string[]): ChildProcess => spawn("/usr/bin/systemd-run", args(box, argv), { stdio: ["ignore", "pipe", "pipe"], env: bus() });

/** 杀掉以后还剩几个。照系统的账数，不听里面的。 */
export async function leftIn(unit: string): Promise<number> {
  const control = (...words: string[]) => spawnSync("/usr/bin/systemctl", ["--user", ...words], { env: bus(), encoding: "utf8" }).stdout.trim();
  const count = () => {
    const group = control("show", "-p", "ControlGroup", "--value", `${unit}.scope`);
    const list = group && `/sys/fs/cgroup${group}/cgroup.procs`;
    return list && existsSync(list) ? readFileSync(list, "utf8").split("\n").filter(Boolean).length : 0;
  };
  let left = count();
  for (let i = 0; left && i < 20; i++) {
    if (i === 5) control("kill", "--signal=KILL", `${unit}.scope`);
    await Bun.sleep(100);
    left = count();
  }
  return left;
}
