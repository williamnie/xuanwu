// ADR-XW-0099 §2.11。页面和 CLI 共用相同的配置合并与检测逻辑。
import { createHash, randomUUID } from "node:crypto";
import { chmodSync, existsSync, mkdirSync, readdirSync, readFileSync, realpathSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";

const MARKER = "xuanwu-session-hook";
const EVENTS = { claude: ["UserPromptSubmit", "Stop", "SessionEnd"], codex: ["UserPromptSubmit", "Stop"] };
const quote = value => `'${value.replaceAll("'", "'\\''")}'`;
const own = hook => typeof hook?.command === "string" && hook.command.trimEnd().endsWith(`# ${MARKER}`);

function read(path) {
  try { return readFileSync(path, "utf8"); } catch (error) { if (error.code === "ENOENT") return null; throw error; }
}
function settings(path) {
  try {
    const value = JSON.parse(read(path) ?? "{}");
    if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error();
    if (value.hooks !== undefined && (!value.hooks || typeof value.hooks !== "object" || Array.isArray(value.hooks)
      || Object.values(value.hooks).some(groups => !Array.isArray(groups)))) throw new Error();
    return value;
  } catch { throw new Error(`无法读取 ${path}；请先检查权限和 JSON 格式`); }
}
function atomicWrite(path, contents, mode) {
  const target = existsSync(path) ? realpathSync(path) : path;
  mkdirSync(dirname(target), { recursive: true, mode: 0o700 });
  const tmp = `${target}.tmp-${randomUUID()}`;
  try {
    writeFileSync(tmp, contents, { flag: "wx", mode });
    chmodSync(tmp, mode);
    renameSync(tmp, target);
  } finally { rmSync(tmp, { force: true }); }
}
function saveSettings(path, next) {
  const old = read(path);
  if (old !== null && JSON.stringify(JSON.parse(old)) === JSON.stringify(next)) return;
  if (old !== null) atomicWrite(`${path}.bak-xuanwu`, old, 0o600);
  atomicWrite(path, JSON.stringify(next, null, 2) + "\n", old === null ? 0o600 : statSync(path).mode & 0o777);
}
function strip(value) {
  for (const [event, groups] of Object.entries(value.hooks ?? {})) {
    const kept = groups.flatMap(group => {
      if (!Array.isArray(group?.hooks) || !group.hooks.some(own)) return [group];
      const hooks = group.hooks.filter(hook => !own(hook));
      return hooks.length ? [{ ...group, hooks }] : [];
    });
    if (kept.length) value.hooks[event] = kept; else delete value.hooks[event];
  }
  return value;
}
function layout(home) {
  const dir = join(home, ".xuanwu", "agent-hooks");
  return { dir, hook: join(dir, "session-hook.mjs"), config: join(dir, "config.json"),
    paths: { claude: join(home, ".claude", "settings.json"), codex: join(home, ".codex", "hooks.json") } };
}
function targets(paths) {
  return existsSync(dirname(paths.codex)) ? ["claude", "codex"] : ["claude"];
}
const command = (node, hook, agent) => `${quote(node)} ${quote(hook)} ${agent} # ${MARKER}`;
function config(path) {
  try { return JSON.parse(read(path)) ?? {}; } catch { return {}; }
}

export function inspectHooks({ home, node, hub, source }) {
  const { hook, config: file, paths } = layout(home);
  const cfg = config(file);
  const agents = targets(paths);
  const complete = agents.every(agent => {
    const groups = settings(paths[agent]).hooks ?? {};
    return EVENTS[agent].every(event => groups[event]?.some(group =>
      !group.matcher && group.hooks?.some(h => h.type === "command" && h.command === command(node, hook, agent))));
  });
  const tokenHash = typeof cfg.token === "string" && cfg.token ? createHash("sha256").update(cfg.token).digest("hex") : "";
  return { agents, tokenHash, complete: complete && cfg.hub === hub && read(hook) === source };
}

export function installHooks({ home, node, hub, token, source }) {
  const { hook, config: file, paths } = layout(home);
  const previous = config(file);
  const effective = token ?? previous.token;
  // spool 属于之前的中心，不能用新中心签发的令牌补发旧会话。
  if (previous.token && previous.hub && previous.hub !== hub && previous.token !== effective
    && readdirSync(dirname(file)).some(name => name === "spool.jsonl" || /^sending-.*\.jsonl$/.test(name))) {
    throw new Error("还有会话等待上报到旧 hub，请先恢复旧连接并完成上报");
  }
  if (!effective) throw new Error("缺少会话上报令牌");
  // 两份配置均解析成功后才开始写。失败可重试；令牌最后切换。
  const plans = targets(paths).map(agent => {
    const value = strip(settings(paths[agent]));
    value.hooks ??= {};
    for (const event of EVENTS[agent]) {
      (value.hooks[event] ??= []).push({ hooks: [{ type: "command", command: command(node, hook, agent), timeout: 5 }] });
    }
    return [paths[agent], value];
  });
  atomicWrite(hook, source, 0o600);
  for (const [path, value] of plans) saveSettings(path, value);
  atomicWrite(file, JSON.stringify({ hub, token: effective }, null, 2) + "\n", 0o600);
}

export function uninstallHooks(home) {
  const { dir, paths } = layout(home);
  for (const path of Object.values(paths)) if (existsSync(path)) saveSettings(path, strip(settings(path)));
  rmSync(dir, { recursive: true, force: true });
}
