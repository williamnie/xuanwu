import type { Database } from "bun:sqlite";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { isSensitiveFieldName } from "../../security/redactionRegistry.ts";
import { checked, type StatusProfile } from "../followup/statusWatch.ts";
import { timeZone } from "../followup/time.ts";
import { SECRET_DIRS, SECRET_NAMES } from "../privateFiles.ts";
import { info, Problem } from "./archive.ts";

type Fields = Record<string, unknown>;
const object = (value: unknown): value is Fields => !!value && typeof value === "object" && !Array.isArray(value);
const record = (value: unknown) => object(value) ? value : {};
const words = (value: unknown) => typeof value === "string" ? value : undefined;
const strings = (value: unknown) => Array.isArray(value) ? value.filter(item => typeof item === "string") : undefined;
const flag = (value: unknown) => typeof value === "boolean" ? value : undefined;

/** 每个收信插件只带这几项设置。Gmail 的应用凭据放在哪不带。 */
const CHATS: Record<string, Record<string, (value: unknown) => unknown>> = {
  dingtalk: { DWS_SELF_ID: words, DWS_KINDS: strings, DWS_GROUPS: strings, DWS_BLOCKED_CHATS: strings },
  "feishu-user": { FEISHU_KINDS: strings, FEISHU_GROUPS: strings, FEISHU_SELF_OPEN_ID: words, FEISHU_BOT_CHATS: strings, FEISHU_SEND_AS_USER: flag },
  gmail: { GMAIL_QUERY: words, GMAIL_INCLUDE_SENT: flag, GMAIL_SELF_ADDRESSES: strings },
};

/** 状态页的地址里带参数的不带走，里面可能是密钥。 */
function statusPages(raw: unknown) {
  const all = Array.isArray(raw) ? raw.filter(object) : [];
  const kept = all.flatMap(one => {
    const good = checked(one as unknown as StatusProfile);
    return good && typeof good.id === "string" && !new URL(good.url).search ? [{ id: good.id, label: good.label, url: good.url, objectKey: good.objectKey, targetVersion: good.targetVersion }] : [];
  });
  const left = all.filter(one => !kept.some(good => good.id === one.id)).map(one => typeof one.id === "string" && /^[\w-]{1,80}$/.test(one.id) ? one.id : "（没有名字）");
  return { kept, left };
}

/** 只带已知的设置字段。命令行参数、插件的任意环境变量和老库位置不要。left 是没带走、要主人自己补的。 */
export function safeSettings(text: string): { text: string; left: string[] } {
  let raw: Fields;
  try {
    raw = JSON.parse(text);
    if (!object(raw)) throw new Error();
  } catch { throw new Problem("settings.json 里的设置读不懂"); }
  const clean: Fields = {};
  if (raw.models) {
    const models = record(raw.models);
    clean.models = Object.fromEntries(["main", "helper"].filter(key => models[key]).map(key => {
      const choice = record(models[key]);
      return [key, { provider: words(choice.provider), model: words(choice.model) }];
    }));
  }
  if (raw.search) {
    const search = record(raw.search), url = URL.parse(words(search.endpoint) ?? "");
    const safe = url && /^https?:$/.test(url.protocol) && !url.username && !url.password && !url.search && !url.hash;
    clean.search = { provider: words(search.provider), endpoint: safe ? search.endpoint : undefined };
  }
  if (raw.files) {
    const files = record(raw.files);
    clean.files = { allow: strings(files.allow), block: strings(files.block) };
  }
  if (raw.plugins) clean.plugins = Object.fromEntries(Object.entries(record(raw.plugins))
    .map(([name, plugin]) => [name, { on: flag(record(plugin).on) }]));
  if (raw.parallel) clean.parallel = Object.fromEntries(Object.entries(record(raw.parallel)).filter(([, count]) => Number.isInteger(count)));
  if (raw.code) {
    const code = record(raw.code);
    clean.code = { prefer: words(code.prefer), ...Object.fromEntries(Object.entries(code)
      .filter(([, value]) => object(value)).map(([id, value]) => {
        const pick = record(value);
        return [id, { model: words(pick.model), effort: words(pick.effort) }];
      })) };
  }
  if (raw.language === "zh" || raw.language === "en") clean.language = raw.language;
  if (typeof raw.timeZone === "string") try { clean.timeZone = timeZone(raw.timeZone); } catch { /* 写坏了的不带 */ }
  const pages = statusPages(raw.statusWatch);
  if (pages.kept.length) clean.statusWatch = pages.kept;
  for (const key of ["followBrowser", "autoSpeak"]) clean[key] = flag(raw[key]);
  if (Number.isFinite(raw.dailyUsdAlert) && raw.dailyUsdAlert as number > 0) clean.dailyUsdAlert = raw.dailyUsdAlert;
  const chats = Object.entries(CHATS).flatMap(([id, known]) => {
    const chat = record(raw.chats)[id];
    if (!object(chat)) return [];
    const set = record(chat.set);
    return [[id, { on: flag(chat.on), accountKey: words(chat.accountKey), mute: strings(chat.mute), set: Object.fromEntries(Object.entries(known).map(([key, keep]) => [key, keep(set[key])])) }]];
  });
  if (chats.length) clean.chats = Object.fromEntries(chats);
  return { text: JSON.stringify(clean, null, 1), left: pages.left.map(id => `设置里的状态页 ${id}`) };
}

export const skip = (name: string) => SECRET_DIRS.has(name) || SECRET_NAMES.some(re => re.test(name))
  || ["node_modules", ".venv", "venv", "__pycache__", ".DS_Store"].includes(name);

const keyPattern = /\b(?:sk-[A-Za-z0-9_-]{20,}|(?:xn|xw)_[A-Za-z0-9_-]{32,}|gh[oprsu]_[a-zA-Z0-9]{20,})\b/g;
/** 一看样子就是密钥的。 */
const tokenPattern = /-----BEGIN (?:[A-Z ]+ )?PRIVATE KEY-----|\bAKIA[0-9A-Z]{16}\b|\bglpat-[\w-]{20,}|\bgithub_pat_\w{20,}|\bxox[abprs]-[\w-]{10,}|\b(?:rk|pk|sk)[-_](?:live|prod|test)[-_][\w-]{12,}|\beyJ[\w-]{8,}\.[\w-]{8,}\.[\w-]{8,}/;
/** 写着 token=某个值的。技能多是代码，变量名叫 token、模板占位、函数调用都不算，要等号后面真是一串又有字母又有数字的字。 */
const valuePattern = /(?:token|secret|password|passwd|api[_-]?key|access[_-]?key|private[_-]?key)["']?\s*(?:=|:(?!\/\/))\s*["']?(?=[\w+/.~-]*\d)(?=[\w+/.~-]*[a-z])[\w+/=.~-]{8,}(?![\w+/=.~(\[-])/i;
/** 每个接口都一样的请求头，不是密钥。 */
const plainHeader = /^(?:accept(?:-\w+)?|content-type|user-agent|cache-control)$/i;
/** 配置文件本身不复制。有人也把同一串密钥贴进过对话或技能，额外拦住这些副本。 */
export function secrets(dir: string) {
  const known = new Set<string>();
  function collect(value: unknown, sensitive = false) {
    if (value && typeof value === "object") {
      for (const [key, item] of Object.entries(value)) if (!plainHeader.test(key)) collect(item, sensitive || isSensitiveFieldName(key)
        || ["access", "refresh", "keys", "verifier", "headers"].includes(key));
    } else if (sensitive && typeof value === "string" && value.length >= 8 && !value.includes("${")) {
      const bare = value.replace(/^Bearer\s+/i, "");
      if (bare.length >= 8) known.add(bare);
      known.add(JSON.stringify(value).slice(1, -1));
    }
  }
  for (const name of ["chatgpt/auth.json", "chatgpt/api-keys.json", "devices.json", "mcp-keys.json", "mcp.json", "settings.json"]) {
    if (name.startsWith("chatgpt/") && !info(join(dir, "chatgpt"))?.isDirectory()) continue;
    const file = join(dir, name);
    if (!info(file)?.isFile()) continue;
    try { collect(JSON.parse(readFileSync(file, "utf8"))); } catch { /* 旧凭据格式不认也绝不复制 */ }
  }
  function mask(text: string): string {
    for (const secret of known) if (text.includes(secret)) text = text.replaceAll(secret, "[已隐藏]");
    return text.replace(keyPattern, "[已隐藏]")
      .replace(/(https?:\/\/)[^/\s"@]+@/gi, "$1[已隐藏]@")
      .replace(/(Bearer\s+)[A-Za-z0-9._~+\/-]{8,}=*/gi, "$1[已隐藏]")
      .replace(/("(?:api[_-]?key|access[_-]?token|refresh[_-]?token|password|private[_-]?key|secret)"\s*:\s*")([^"\\]|\\.)+(")/gi, "$1[已隐藏]$3");
  }
  function privateFile(data: Buffer) {
    const text = data.toString("utf8");
    return mask(text) !== text || tokenPattern.test(text) || valuePattern.test(text);
  }
  return { mask, privateFile };
}

/** 只在临时快照上做。MCP 安装参数还会写到授权和只增不改的流水里，不能光跳过 mcp.json。 */
export function hideKeys(db: Database, path: string, mask: (s: string) => string) {
  const main = path === "xuanwu.db";
  const trigger = main && db.query<{ sql: string }, []>("select sql from sqlite_master where type='trigger' and name='journal_no_update'").get();
  db.run("pragma secure_delete=on");
  db.transaction(() => {
    if (trigger) db.run("drop trigger journal_no_update");
    if (main) {
      db.run(`update journal set text='已省略接入参数', status=null where status='mcp_add' or status like 'mcp_add %'
        or action in (select id from grants where action='mcp_add')`);
      db.run(`update grants set args='{}', print='', spec='{}', state=case when state in ('done','failed','void') then state else 'void' end
        where action='mcp_add' and kind!='ban'`);
    }
    // 列名来自固定的表结构。逐行处理，避免把整段历史读进内存。
    const tables = db.query("select name from sqlite_master where type='table' and name not like 'sqlite_%'").all() as { name: string }[];
    const quote = (name: string) => '"' + name.replaceAll('"', '""') + '"';
    for (const { name } of tables) {
      const fields = db.query("select name from pragma_table_info(?) where upper(type)='TEXT'").all(name) as { name: string }[];
      if (!fields.length) continue;
      const columns = fields.map(field => quote(field.name));
      const query = db.query(`select rowid as backup_row, ${columns.join(",")} from ${quote(name)}`);
      for (const row of query.iterate() as Iterable<Record<string, unknown>>) {
        for (const field of fields) {
          const value = row[field.name];
          if (typeof value !== "string") continue;
          const safe = mask(value);
          if (safe !== value) db.query(`update ${quote(name)} set ${quote(field.name)}=? where rowid=?`).run(safe, row.backup_row as number);
        }
      }
    }
    if (trigger) db.run(trigger.sql);
  })();
}
