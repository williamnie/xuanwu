// ADR-XW-0099 §2.11。页面和 CLI 共用相同的配置合并与检测逻辑。
import { createHash, randomUUID } from "node:crypto";
import { chmodSync, existsSync, mkdirSync, readdirSync, readFileSync, realpathSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";

export const MARKER = "xuanwu-session-hook";
const EVENTS = { claude: ["UserPromptSubmit", "Stop", "SessionEnd"], codex: ["UserPromptSubmit", "Stop"] };
const AGY_EVENTS = ["PreInvocation", "Stop"];
const quote = value => `'${value.replaceAll("'", "'\\''")}'`;
export const own = hook => typeof hook?.command === "string" && hook.command.trimEnd().endsWith(`# ${MARKER}`);

function piExtensionSource(node, hook) {
  return [
    `// Installed by xuanwu (${MARKER}). Reports standalone Pi TUI sessions to Xuanwu.`,
    `import { spawn } from "node:child_process";`,
    `const NODE = ${JSON.stringify(node)};`,
    `const HOOK = ${JSON.stringify(hook)};`,
    `function emit(payload: Record<string, unknown>) {`,
    `  if (process.env.XUANWU_MANAGED_EXECUTION === "1") return;`,
    `  try {`,
    `    const child = spawn(NODE, [HOOK, "pi-coding-agent"], { stdio: ["pipe", "ignore", "ignore"], detached: true });`,
    `    child.stdin?.end(JSON.stringify(payload));`,
    `    child.unref();`,
    `  } catch {}`,
    `}`,
    `function extractAssistant(messages: unknown): string {`,
    `  if (!Array.isArray(messages)) return "";`,
    `  for (let i = messages.length - 1; i >= 0; i--) {`,
    `    const msg = messages[i] as { role?: string; content?: unknown } | null;`,
    `    if (msg?.role !== "assistant") continue;`,
    `    if (typeof msg.content === "string" && msg.content.trim()) return msg.content.trim();`,
    `    if (Array.isArray(msg.content)) {`,
    `      const text = msg.content.filter((c: any) => c?.type === "text" && typeof c.text === "string").map((c: any) => c.text).join("\\n").trim();`,
    `      if (text) return text;`,
    `    }`,
    `  }`,
    `  return "";`,
    `}`,
    `export default function xuanwuSessionHookExtension(pi: any) {`,
    `  const common = (ctx: any) => ({`,
    `    session_id: String(ctx?.sessionManager?.getSessionId?.() ?? ""),`,
    `    cwd: typeof ctx?.cwd === "string" ? ctx.cwd : process.cwd(),`,
    `    session_title: typeof pi?.getSessionName === "function" ? String(pi.getSessionName() ?? "") : ""`,
    `  });`,
    `  pi.on("before_agent_start", (event: any, ctx: any) => {`,
    `    if (ctx?.mode !== "tui") return;`,
    `    emit({ hook_event_name: "UserPromptSubmit", ...common(ctx), prompt: String(event?.prompt ?? "") });`,
    `  });`,
    `  pi.on("agent_end", (event: any, ctx: any) => {`,
    `    if (ctx?.mode !== "tui") return;`,
    `    emit({ hook_event_name: "Stop", ...common(ctx), last_assistant_message: extractAssistant(event?.messages) });`,
    `  });`,
    `  pi.on("session_shutdown", (_event: any, ctx: any) => {`,
    `    if (ctx?.mode !== "tui") return;`,
    `    emit({ hook_event_name: "SessionEnd", ...common(ctx) });`,
    `  });`,
    `}`,
    ""
  ].join("\n");
}

export function read(path) {
  try { return readFileSync(path, "utf8"); } catch (error) { if (error.code === "ENOENT") return null; throw error; }
}
export function settings(path) {
  try {
    const value = JSON.parse(read(path) ?? "{}");
    if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error();
    if (value.hooks !== undefined && (!value.hooks || typeof value.hooks !== "object" || Array.isArray(value.hooks)
      || Object.values(value.hooks).some(groups => !Array.isArray(groups)))) throw new Error();
    return value;
  } catch { throw new Error(`无法读取 ${path}；请先检查权限和 JSON 格式`); }
}
export function atomicWrite(path, contents, mode) {
  const target = existsSync(path) ? realpathSync(path) : path;
  mkdirSync(dirname(target), { recursive: true, mode: 0o700 });
  const tmp = `${target}.tmp-${randomUUID()}`;
  try {
    writeFileSync(tmp, contents, { flag: "wx", mode });
    chmodSync(tmp, mode);
    renameSync(tmp, target);
  } finally { rmSync(tmp, { force: true }); }
}
export function saveSettings(path, next) {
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
export function layout(home) {
  const dir = join(home, ".xuanwu", "agent-hooks");
  return { dir, hook: join(dir, "session-hook.mjs"), config: join(dir, "config.json"),
    paths: {
      claude: join(home, ".claude", "settings.json"),
      codex: join(home, ".codex", "hooks.json"),
      antigravity: join(home, ".gemini", "config", "hooks.json"),
      "pi-coding-agent": join(home, ".pi", "agent", "extensions", `${MARKER}.ts`)
    } };
}
function targets(paths) {
  const list = ["claude"];
  if (existsSync(dirname(paths.codex))) list.push("codex");
  if (existsSync(dirname(paths.antigravity))) list.push("antigravity");
  if (existsSync(dirname(dirname(paths["pi-coding-agent"])))) list.push("pi-coding-agent");
  return list;
}
export function agySettings(path) {
  try {
    const value = JSON.parse(read(path) ?? "{}");
    if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error();
    return value;
  } catch { throw new Error(`无法读取 ${path}；请先检查权限和 JSON 格式`); }
}
export const command = (node, hook, agent) => `${quote(node)} ${quote(hook)} ${agent} # ${MARKER}`;
function config(path) {
  try { return JSON.parse(read(path)) ?? {}; } catch { return {}; }
}

export function inspectHooks({ home, node, hub, source }) {
  const { hook, config: file, paths } = layout(home);
  const cfg = config(file);
  const agents = targets(paths);
  const complete = agents.every(agent => {
    if (agent === "antigravity") {
      const spec = agySettings(paths.antigravity)[MARKER];
      return Boolean(spec && typeof spec === "object" && AGY_EVENTS.every(event =>
        Array.isArray(spec[event]) && spec[event].some(h => h?.type === "command" && h?.command === command(node, hook, "antigravity"))));
    }
    if (agent === "pi-coding-agent") {
      return read(paths["pi-coding-agent"]) === piExtensionSource(node, hook);
    }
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
  // 所有配置均解析成功后才开始写。失败可重试；令牌最后切换。
  const jsonPlans = [];
  let writePiExtension = false;
  for (const agent of targets(paths)) {
    if (agent === "antigravity") {
      const value = agySettings(paths.antigravity);
      value[MARKER] = Object.fromEntries(AGY_EVENTS.map(event => [event, [{ type: "command", command: command(node, hook, "antigravity"), timeout: 5 }]]));
      jsonPlans.push([paths.antigravity, value]);
      continue;
    }
    if (agent === "pi-coding-agent") {
      writePiExtension = true;
      continue;
    }
    const value = strip(settings(paths[agent]));
    value.hooks ??= {};
    for (const event of EVENTS[agent]) {
      (value.hooks[event] ??= []).push({ hooks: [{ type: "command", command: command(node, hook, agent), timeout: 5 }] });
    }
    jsonPlans.push([paths[agent], value]);
  }
  atomicWrite(hook, source, 0o600);
  for (const [path, value] of jsonPlans) saveSettings(path, value);
  if (writePiExtension) atomicWrite(paths["pi-coding-agent"], piExtensionSource(node, hook), 0o600);
  atomicWrite(file, JSON.stringify({ hub, token: effective }, null, 2) + "\n", 0o600);
}

/** 新玄武的装法：只在本机记，不要 hub 和凭据。登记过、还能跑的一字不动，不然 Codex 要主人重新信任一次。 */
export function installLocal({ home, node, source, commitEvidence = false }) {
  const { hook, paths } = layout(home);
  const runs = (one, agent) => {
    const [, program, rest] = /^'([^']+)' (.*)$/.exec(one?.command ?? "") ?? [];
    return one?.type === "command" && !!program && existsSync(program) && rest === `${quote(hook)} ${agent} # ${MARKER}`;
  };
  const plans = [];
  for (const agent of ["claude", "codex"]) {
    if (!existsSync(dirname(paths[agent]))) continue;
    const value = settings(paths[agent]);
    const wanted = [...EVENTS[agent].map(event => ({ event, matcher: undefined })),
      ...(commitEvidence ? ["PreToolUse", "PostToolUse"].flatMap(event => (agent === "claude" ? ["Bash", "Write"] : ["Bash"])
        .map(matcher => ({ event, matcher }))) : [])];
    const missing = wanted.filter(({ event, matcher }) => !value.hooks?.[event]?.some(group => (group.matcher || undefined) === matcher && group.hooks?.some(one => runs(one, agent))));
    if (!missing.length) continue;
    value.hooks ??= {};
    for (const { event, matcher } of missing) {
      const current = value.hooks[event] ?? [];
      const kept = current.flatMap(group => {
        if ((group.matcher || undefined) !== matcher || !Array.isArray(group.hooks)) return [group];
        const hooks = group.hooks.filter(one => !own(one));
        return hooks.length ? [{ ...group, hooks }] : [];
      });
      value.hooks[event] = [...kept, { ...(matcher ? { matcher } : {}), hooks: [{ type: "command", command: command(node, hook, agent), timeout: 5 }] }];
    }
    plans.push([agent, value]);
  }
  // agy 的 hook 按名字分组，自己占一组，别人的不碰。
  if (existsSync(dirname(paths.antigravity))) {
    const value = agySettings(paths.antigravity), mine = value[MARKER] ?? {};
    const missing = AGY_EVENTS.filter(event => !Array.isArray(mine[event]) || !mine[event].some(one => runs(one, "antigravity")));
    if (missing.length) {
      value[MARKER] = { ...mine, ...Object.fromEntries(missing.map(event => [event, [{ type: "command", command: command(node, hook, "antigravity"), timeout: 5 }]])) };
      plans.push(["antigravity", value]);
    }
  }
  if (read(hook) !== source) atomicWrite(hook, source, 0o600);
  for (const [agent, value] of plans) saveSettings(paths[agent], value);
  return plans.map(([agent]) => agent);
}

export function uninstallHooks(home) {
  const { dir, paths } = layout(home);
  for (const agent of ["claude", "codex"]) if (existsSync(paths[agent])) saveSettings(paths[agent], strip(settings(paths[agent])));
  if (existsSync(paths.antigravity)) {
    const value = agySettings(paths.antigravity);
    delete value[MARKER];
    saveSettings(paths.antigravity, value);
  }
  if (existsSync(paths["pi-coding-agent"])) rmSync(paths["pi-coding-agent"], { force: true });
  rmSync(dir, { recursive: true, force: true });
}
