/**
 * 后台回合里，「以后都允许」能省掉批准的那一小类命令：逐个参数、连同文件本身都核对过，确实只读一个本机文件（ADR-XW-0104 §8）。
 *
 * 后台没有主人在场，授权又只记了程序名：同一个 unzip 既能列目录也能覆盖文件，ffprobe 能连网、能写日志。
 * 所以光有授权不够，这里认不出的写法一律还是要批准。核对过的命令不经 Shell，直接用核对过的程序和真实路径执行，
 * 免得别名、同名程序、`~`、软链接让「核对的」和「执行的」不是同一样东西。
 */
import { accessSync, closeSync, constants, openSync, readSync, realpathSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { basename, resolve } from "node:path";
import { alwaysAllowableProgram, SENSITIVE_ARG, splitSimpleWords, type HostShellRequest } from "./hostShell.ts";

export type VerifiedRead = { program: string; argv: string[] };

const SYSTEM_BIN_DIRS = ["/usr/bin", "/bin", "/opt/homebrew/bin", "/usr/local/bin"];
/** 自动挂载的远端目录：读一下就会连出去。 */
const REMOTE_ROOTS = ["/net/", "/Network/", "/home/.automount/"];

/** 每个程序：参数里只能有认得的显示选项和一个文件；返回选项和那个文件，认不出返回 undefined。 */
const READERS: Record<string, (args: string[]) => { before: string[]; file: string } | undefined> = {
  unzip: ([option, file, ...rest]) => (option === "-l" || option === "-v") && file && rest.length === 0 ? { before: [option], file } : undefined,
  sed: ([option, script, file, ...rest]) => option === "-n" && /^\d+(,(\d+|\$))?p$/.test(script ?? "") && file && rest.length === 0
    ? { before: [option, script!], file } : undefined,
  ffprobe: ffprobeArgs
};
const FFPROBE_FLAGS = new Set(["-hide_banner", "-show_format", "-show_streams", "-show_chapters", "-pretty"]);
const FFPROBE_WRITER = /^(default|compact|csv|flat|ini|json|xml)(=[a-z_]+=[a-z0-9]+(:[a-z_]+=[a-z0-9]+)*)?$/;
const FFPROBE_VALUES: Record<string, RegExp> = {
  "-v": /^(quiet|panic|fatal|error|warning|info)$/,
  "-loglevel": /^(quiet|panic|fatal|error|warning|info)$/,
  "-of": FFPROBE_WRITER,
  "-print_format": FFPROBE_WRITER,
  "-select_streams": /^[vasdt](:\d+)?$|^\d+$/,
  "-show_entries": /^[a-z_]+(=[a-z0-9_,]+)?(:[a-z_]+(=[a-z0-9_,]+)?)*$/
};

export function verifiedLocalRead(request: HostShellRequest): VerifiedRead | undefined {
  // 不能「以后都允许」的，不必再去碰它的文件。
  if (!alwaysAllowableProgram(request.command)) return undefined;
  const [token, ...args] = splitSimpleWords(request.command) ?? [];
  if (!token) return undefined;
  const name = basename(token);
  const read = Object.hasOwn(READERS, name) ? READERS[name]!(args) : undefined;
  if (!read) return undefined;
  const program = SYSTEM_BIN_DIRS.map((dir) => `${dir}/${name}`).filter((path) => token === name || token === path).find(isFile);
  const file = localFile(read.file, request.cwd);
  if (!program || !file || (name === "ffprobe" && !isMedia(file))) return undefined;
  return { program: name, argv: [program, ...read.before, file] };
}

function ffprobeArgs(args: string[]) {
  const before: string[] = [];
  let file = "";
  for (let index = 0; index < args.length; index += 1) {
    const arg = args[index]!;
    if (FFPROBE_FLAGS.has(arg)) { before.push(arg); continue; }
    const value = args[index + 1] ?? "";
    if (Object.hasOwn(FFPROBE_VALUES, arg)) {
      if (!FFPROBE_VALUES[arg]!.test(value)) return undefined;
      before.push(arg, value);
      index += 1;
      continue;
    }
    if (arg === "-i" && !value.startsWith("-")) continue;
    if (arg.startsWith("-") || file) return undefined;
    file = arg;
  }
  // 执行时也只准它读本机文件：核对之后文件被换成清单，也连不出去。
  return file ? { before: [...before, "-protocol_whitelist", "file"], file } : undefined;
}

/** 真实存在的本机普通文件。带冒号（协议）、通配符、`%`（序列）的不认；软链接按它真正指向的文件算。 */
function localFile(path: string, cwd: string): string {
  if (/^-|^~|[:%*?[\]\\\n]/.test(path)) return "";
  try {
    const real = realpathSync(resolve(cwd, path));
    if ([path, real].some((item) => SENSITIVE_ARG.test(item)) || REMOTE_ROOTS.some((root) => real.startsWith(root))) return "";
    if (/[:%*?[\]\\\n]/.test(real) || real.startsWith(`${homedir()}/.xuanwu/`)) return "";
    accessSync(real, constants.R_OK);
    return isFile(real) ? real : "";
  } catch { return ""; }
}

function isFile(path: string): boolean {
  try { return statSync(path).isFile(); } catch { return false; }
}

/** ffprobe 认内容不认扩展名：播放列表、拼接清单会让它再去开别的文件或地址，所以只认开头确实是音视频或图片的。 */
function isMedia(path: string): boolean {
  const head = Buffer.alloc(12);
  try {
    const handle = openSync(path, "r");
    try { if (readSync(handle, head, 0, 12, 0) < 12) return false; } finally { closeSync(handle); }
  } catch { return false; }
  const text = head.toString("latin1");
  return ["ftyp", "moov", "mdat", "wide", "free", "skip"].includes(text.slice(4, 8)) || (text.startsWith("RIFF") && ["WAVE", "AVI ", "WEBP"].includes(text.slice(8, 12)))
    || ["\x1a\x45\xdf\xa3", "OggS", "fLaC", "ID3", "\xff\xfb", "\xff\xf3", "\xff\xf1", "\x89PNG", "\xff\xd8\xff", "GIF8"].some((magic) => text.startsWith(magic));
}
