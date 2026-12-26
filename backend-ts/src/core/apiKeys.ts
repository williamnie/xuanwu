import { chmodSync, lstatSync, readFileSync, renameSync, unlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { getModels } from "@earendil-works/pi-ai/compat";
import { type KeyAccount, keyBrain, type KeyFetch } from "./keyBrain.ts";
import type { Brain } from "./model.ts";
import { type VoiceAccount, voiceAccount } from "./app/voice.ts";
import { Refused } from "./turn.ts";

const presets = [
  { provider: "openai", name: "OpenAI", model: "gpt-4.1-mini" },
  { provider: "anthropic", name: "Claude", model: "claude-haiku-4-5" },
  { provider: "google", name: "Gemini", model: "gemini-2.5-flash" },
  { provider: "openrouter", name: "OpenRouter", model: "openai/gpt-4.1-mini" },
] as const;
const custom = { provider: "custom", name: "自填地址", model: "" };
const all = [...presets, custom];
const catalog = new Map<string, string[]>(presets.map(one => [one.provider, getModels(one.provider).map(model => model.id).filter(id => !id.endsWith(":batch"))]));

interface SearchKey { provider: string; apiKey: string; endpoint?: string }

export interface KeyView {
  provider: string;
  name: string;
  configured: boolean;
  hasKey: boolean;
  model: string;
}

function field(value: unknown, label: string, max: number) {
  if (typeof value !== "string" || !value.trim() || value.length > max || /[\x00-\x1f\x7f]/.test(value)) throw new Refused("请检查" + label + "。");
  return value.trim();
}

function accountOf(body: Record<string, unknown>, old?: KeyAccount): KeyAccount {
  const preset = all.find(one => one.provider === body.provider);
  if (!preset) throw new Refused("请选择列表里的服务。");
  const { provider } = preset;
  const apiKey = provider === "custom" && (body.apiKey === undefined || body.apiKey === "")
    ? "" : field(body.apiKey, "密钥", 4096);
  if (/[^!-~]/.test(apiKey)) throw new Refused("密钥里有空格或不支持的字符。");
  if (provider !== "custom") {
    const model = field(body.model ?? old?.model ?? preset.model, "模型名", 256);
    if (!catalog.get(provider)?.includes(model)) throw new Refused("列表里没有这个模型，请检查模型名。");
    return { provider, name: preset.name, model, apiKey };
  }
  const name = field(body.name ?? old?.name, "名字", 64);
  const model = field(body.model ?? old?.model, "模型名", 256);
  const raw = field(body.baseUrl ?? old?.baseUrl, "地址", 2048);
  const url = URL.parse(raw);
  if (!url || !/^https?:\/\//i.test(raw) || url.username || url.password || /[?#\\\s]/.test(raw)) {
    throw new Refused("请填 http 或 https 开头的接口地址，不要带账号、密钥或查询参数。");
  }
  const baseUrl = url.href.replace(/\/+$/, "").replace(/\/chat\/completions$/, "");
  if (old && (baseUrl !== old.baseUrl || model !== old.model || name !== old.name)) throw new Refused("要换地址、名字或模型，请先删掉原来的服务。");
  if (apiKey && [name, model, baseUrl].some(value => value.includes(apiKey))) throw new Refused("密钥只能填在密钥框里。");
  if (old && body.apiKey === undefined) throw new Refused("请填写新密钥，或明确留空。");
  return { provider, name, model, apiKey, baseUrl };
}

/** openChatGPT 已把这个目录检查并收紧到 0700。另存一份，Pi 续订阅、退出登录都不会覆盖密钥。 */
export function openKeys(dir: string, send?: KeyFetch) {
  const home = join(dir, "chatgpt"), file = join(home, "api-keys.json");
  const saved = new Map<string, KeyAccount>();
  // 语音和搜索密钥跟模型密钥用同一份文件，但不能出现在可选模型里。
  let voices = new Map<string, VoiceAccount>();
  let searches = new Map<string, SearchKey>();
  /** 认不得的先不用，写回去时原样留着，不能替主人丢掉。 */
  const unread: Array<{ provider?: unknown } | null> = [];
  // 模型名会进设置、手机状态和用量记录。要在试用前检查，也要防住旧版写入的误填。
  function containsKey(body: Record<string, unknown>, keys: string[]) {
    const fields = [body.name, body.model, body.voice, body.baseUrl];
    return keys.some(key => key && fields.some(value => typeof value === "string" && value.includes(key)));
  }
  function checkPublic(body: Record<string, unknown>) {
    if (containsKey(body, [...voices.values()].map(one => one.apiKey))) {
      throw new Refused("密钥只能填在密钥框里。");
    }
  }
  const info = lstatSync(file, { throwIfNoEntry: false });
  if (info) {
    if (!info.isFile() || info.nlink !== 1) throw new Error("接口密钥文件不对");
    chmodSync(file, 0o600);
    try {
      const rows = JSON.parse(readFileSync(file, "utf8"));
      const voiceKeys = rows.filter((row: VoiceAccount | null) => row?.provider === "voice:asr" || row?.provider === "voice:tts")
        .map((row: VoiceAccount) => row.apiKey).filter((value: unknown) => typeof value === "string");
      for (const raw of rows) {
        try {
          // 下次写密钥文件时也保留停用标记，免得原服务换密钥后这条又被启用。
          if (raw.blockedBySecret || containsKey(raw, voiceKeys)) {
            unread.push({ ...raw, blockedBySecret: true });
            console.warn("[core] 有一项设置的公开字段含有密钥，已停用，请重新填写。");
            continue;
          }
          if (raw.provider === "voice:asr" || raw.provider === "voice:tts") {
            voices.set(raw.provider, voiceAccount(raw.provider === "voice:asr" ? "asr" : "tts", raw));
            continue;
          }
          if (raw.provider === "search:brave" || raw.provider === "search:tavily") {
            searches.set(raw.provider, { provider: raw.provider, apiKey: field(raw.apiKey, "搜索密钥", 4096), endpoint: raw.endpoint });
            continue;
          }
          // 试问用的模型会从 Pi 的列表里下架，换回这家默认的，密钥照用。
          const preset = presets.find(one => one.provider === raw.provider);
          const one = accountOf(preset && !catalog.get(preset.provider)?.includes(raw.model) ? { ...raw, model: preset.model } : raw);
          saved.set(one.provider, one);
        } catch { unread.push(raw); console.warn("[core] 有一条接口密钥认不得，先不用它"); }
      }
    } catch { throw new Error("接口密钥文件读不出来，请检查数据目录。"); }
  }

  function writeText(text: string) {
    if (!lstatSync(home).isDirectory()) throw new Refused("密钥目录不对，请检查数据目录。");
    const temp = file + "." + crypto.randomUUID();
    try {
      writeFileSync(temp, text, { mode: 0o600, flag: "wx" });
      renameSync(temp, file);
    } catch {
      try { unlinkSync(temp); } catch { /* 没写出文件 */ }
      throw new Refused("密钥没改成，请检查数据目录能不能写。");
    }
  }

  function write(models: Map<string, KeyAccount>, search: Map<string, SearchKey>, voice = voices) {
    writeText(JSON.stringify([...models.values(), ...search.values(), ...voice.values(),
      ...unread.filter(one => ![models, search, voice].some(group => group.has(String(one?.provider))))]));
  }

  const voice = {
    checkPublic,
    get: (kind: string) => voices.get("voice:" + kind),
    keep(kind: string, one?: VoiceAccount) {
      const next = new Map(voices);
      if (one) next.set(one.provider, one);
      else next.delete("voice:" + kind);
      write(saved, searches, next);
      voices = next;
    },
  };

  const search = {
    get: (provider: string) => searches.get("search:" + provider),
    keep(id: string, apiKey: string, endpoint: string | undefined, save: () => void) {
      const provider = "search:" + id;
      const next = new Map(searches).set(provider, { provider, apiKey, endpoint });
      write(saved, next);
      try { save(); }
      catch (error) { write(saved, searches); throw error; }
      searches = next;
    },
  };

  function keep(provider: string, change?: KeyAccount) {
    const next = new Map(saved);
    if (change) next.set(provider, change);
    else next.delete(provider);
    write(next, searches);
    // 试通、落盘后才让现有主脑和帮手在下次请求时取到新密钥。
    const old = saved.get(provider);
    if (old && change) Object.assign(old, change);
    else if (change) saved.set(provider, change);
    else saved.delete(provider);
  }

  const view = (): KeyView[] => all.map(preset => {
    const one = saved.get(preset.provider);
    const { provider, name, model } = one ?? preset;
    return { provider, name, model, configured: !!one, hasKey: !!one?.apiKey };
  });
  // 旧设置中的 openai 永远指订阅，密钥选择单独标明。
  const choices = () => [...saved.values()].flatMap(one =>
    (catalog.get(one.provider) ?? [one.model]).map(model => ({ provider: "key:" + one.provider, model })));
  const make = (provider: string, model: string) => {
    const one = saved.get(provider.slice(4));
    if (!one) throw new Error("还没配这个接口");
    return keyBrain(one, model, send);
  };

  /** 引导试问和创建两套运行时都用候选密钥。两份文件都写好以前，不动正在用的密钥。 */
  function prepare(body: Record<string, unknown>) {
    if (body.act !== "save" || typeof body.provider !== "string") throw new Refused("请填好接口再试。");
    checkPublic(body);
    const one = accountOf(body, saved.get(body.provider));
    return {
      choice: { provider: "key:" + one.provider, model: one.model },
      make: () => keyBrain(one, one.model, send),
      commit(saveModels: () => void) {
        const before = lstatSync(file, { throwIfNoEntry: false });
        if (before && (!before.isFile() || before.nlink !== 1)) throw new Refused("接口密钥文件不对");
        const previous = before ? readFileSync(file, "utf8") : undefined;
        write(new Map(saved).set(one.provider, one), searches);
        try { saveModels(); }
        catch (error) {
          if (previous === undefined) unlinkSync(file);
          else writeText(previous);
          throw error;
        }
        saved.set(one.provider, one);
      },
    };
  }

  async function change(body: Record<string, unknown>, using: { name: string; model: string }[], probe: (brain: Brain) => Promise<void>) {
    const { provider } = body;
    if (typeof provider !== "string") throw new Refused("请选择服务。");
    const old = saved.get(provider);
    if (body.act === "remove" && old) {
      if (using.length) throw new Refused(using.map(one => one.name).join("和") + "正在用，请先换掉再删。");
      keep(provider);
      return;
    }
    if (body.act !== "save") throw new Refused("请重新选择要改的服务。");
    checkPublic(body);
    const one = accountOf(body, old);
    const models = using.length ? using.map(role => role.model) : [one.model];
    for (const model of new Set(models)) await probe(await keyBrain(one, model, send));
    keep(provider, one);
  }
  return { view, choices, make, change, prepare, search, voice };
}
