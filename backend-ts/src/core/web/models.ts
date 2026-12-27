import { ModelRuntime } from "@earendil-works/pi-coding-agent";
import { usageFrom } from "../usage.ts";
import { type KeyView, openKeys } from "../apiKeys.ts";
import type { KeyFetch } from "../keyBrain.ts";
import { type ChatGPTMock, type ChatGPTView, openChatGPT } from "../chatgpt.ts";
import { type Brain, brainOf, codexBrain, type Used } from "../model.ts";
import { modelFailure } from "../modelFailure.ts";
import { Refused } from "../turn.ts";
import { openVoice, type VoiceView } from "../app/voice.ts";
import { openSearch, type SearchChoice, type SearchView } from "./search.ts";

const roles = ["main", "helper"] as const;
type Role = typeof roles[number];
const label = { main: "主脑", helper: "帮手" };
const CODEX = "openai-codex";
interface Choice { provider: string; model: string }
export type ModelSettings = Record<Role, Choice>;
export interface ModelView extends ModelSettings { choices: Choice[]; keys: KeyView[]; chatgpt: ChatGPTView; search: SearchView; voice: VoiceView }
type Make = (model: string, dir: string) => Promise<Brain>;
export interface ModelDefaults { main: string; helper: string; make?: Make; chatgpt?: ChatGPTMock; keyFetch?: KeyFetch; voiceTimeoutMs?: number }

const matches = (one: Choice, other: unknown) => !!other && typeof other === "object"
  && "provider" in other && one.provider === other.provider && "model" in other && one.model === other.model;

function problem(error: unknown, signal: AbortSignal): string {
  if (signal.aborted) return "等了太久或网页已断开。";
  const why = error instanceof Error ? error.message : String(error);
  if (/model_not_found|model is not supported|not supported when using Codex|do not have access to (this |the )?model/i.test(why)) {
    return "这个账号用不了该模型，请换一个。";
  }
  return modelFailure(why, false).text;
}

/** 单独问一句，不带对话、记忆或工具。Pi 有时把错误当成最后一条消息交回来。 */
async function probe(brain: Brain, signal: AbortSignal): Promise<void> {
  const reply = await brain.runtime.completeSimple(brain.model, {
    messages: [{ role: "user", content: "在吗？请只回一个好字。", timestamp: Date.now() }],
  }, { reasoning: brain.thinking, signal });
  signal.throwIfAborted();
  if (reply.errorMessage) throw new Error(reply.errorMessage);
  if (reply.stopReason !== "stop" || !reply.content.some(part => part.type === "text" && part.text.trim())) throw new Refused("模型没有正常回话。");
}

/** 正在跑的回合和活各自留着原来的 Brain。只有接新活时才读这里的选择。 */
export async function openModels(dir: string, defaults: ModelDefaults, saved: Partial<ModelSettings> | undefined, real: boolean, readSearch: () => SearchChoice | undefined, human?: (text: string) => string) {
  const chatgpt = await openChatGPT(dir, defaults.chatgpt);
  const keys = openKeys(dir, defaults.keyFetch);
  const voice = openVoice(keys.voice, defaults.voiceTimeoutMs, human);
  const search = openSearch(readSearch, keys.search);
  const providers = new Map<string, Make>([[CODEX, defaults.make ?? codexBrain], ["openai", chatgpt.make]]);
  const make = (choice: Choice) => choice.provider.startsWith("key:")
    ? keys.make(choice.provider, choice.model) : providers.get(choice.provider)!(choice.model, dir);
  async function initial(role: Role) {
    const previous = saved?.[role];
    if (previous && (providers.has(previous.provider) || keys.choices().some(one => matches(one, previous))) && typeof previous.model === "string") {
      const choice = { provider: previous.provider, model: previous.model };
      try { return { choice, brain: await make(choice) }; }
      catch { console.warn(`[core] 上次选的${label[role]}用不了，先用启动时指定的模型`); }
    }
    const fallback = { provider: CODEX, model: defaults[role] };
    try { return { choice: fallback, brain: await make(fallback) }; }
    catch {
      // 启动指定的型号也可能已经下架。只借 Pi 的内置列表让网页能选，不拿别的凭据代答。
      const runtime = await ModelRuntime.create({ modelsPath: null, authPath: "/dev/null", refreshOnCreate: false });
      const model = runtime.getModel(CODEX, fallback.model) ?? runtime.getModels(CODEX)[0];
      const brain = brainOf(runtime, model);
      brain.online = false;
      return { choice: fallback, brain };
    }
  }
  let active = { main: await initial("main"), helper: await initial("helper") };
  const { runtime } = active.main.brain;
  const codex = runtime.getModels(CODEX).map(({ id }) => ({ provider: CODEX, model: id }));
  const both = [...codex, ...chatgpt.models.map(model => ({ provider: "openai", model }))];
  const choices = () => [...(chatgpt.view().status === "ready" ? both : codex), ...keys.choices()];
  let saving = false;

  async function apiKeys(body: Record<string, unknown>, signal: AbortSignal, spent: (usage: Used) => void) {
    if (saving) throw new Refused("还在试问模型，等它答完再改。");
    const using = roles.filter(role => active[role].choice.provider === "key:" + body.provider)
      .map(role => ({ name: label[role], model: active[role].choice.model }));
    saving = true;
    const until = AbortSignal.any([signal, AbortSignal.timeout(45_000)]);
    try {
      await keys.change(body, using, async brain => {
        brain.onUsage = spent;
        await probe(brain, until);
      });
    } catch (error) {
      if (error instanceof Refused) throw error;
      throw new Refused("没保存，试问失败。" + problem(error, until));
    } finally { saving = false; }
  }

  /** 第一次只选一个型号，试问一次，主脑和帮手各自拿一个运行时。 */
  async function connect(body: Record<string, unknown>, signal: AbortSignal, keep: (change: { models: ModelSettings }) => void, spent: (usage: Used) => void) {
    if (saving) throw new Refused("还在试问模型，等它答完再改。");
    saving = true;
    const until = AbortSignal.any([signal, AbortSignal.timeout(45_000)]);
    try {
      const key = body.key ? keys.prepare(body.key as Record<string, unknown>) : undefined;
      const choice = key?.choice ?? choices().find(one => matches(one, body.choice));
      if (!choice) throw new Refused("请先选一个模型。");
      const create = key?.make ?? (() => make(choice));
      const main = await create();
      main.onUsage = spent;
      await probe(main, until);
      const helper = await create();
      until.throwIfAborted();
      main.onUsage = active.main.brain.onUsage;
      helper.onUsage = active.helper.brain.onUsage;
      const saveModels = () => keep({ models: { main: choice, helper: choice } });
      try {
        if (key) key.commit(saveModels);
        else saveModels();
      } catch (error) {
        if (error instanceof Refused) throw error;
        throw new Refused("设置没写进去，请检查数据目录能不能写。");
      }
      active = { main: { choice, brain: main }, helper: { choice, brain: helper } };
    } catch (error) {
      if (error instanceof Refused) throw error;
      throw new Refused("试问失败。" + problem(error, until));
    } finally { saving = false; }
  }

  /** 两格一起改时，先核对整张表，全部试通并写进设置以后才一起换。 */
  async function save(body: Record<string, unknown>, signal: AbortSignal, keep: (change: { models: ModelSettings }) => void, spent: (usage: Used) => void) {
    if (saving) throw new Refused("还在试上次选的模型，等它答完再改。");
    const changes = roles.filter(role => role in body && !matches(active[role].choice, body[role])).map(role => {
      const choice = choices().find(one => matches(one, body[role]));
      if (!choice) throw new Refused(`没换。${label[role]}只能选列表里的模型。`);
      return { role, choice };
    });
    if (!changes.length) throw new Refused("先选一个不同的模型。");

    saving = true;
    try {
      const next = { ...active };
      const until = AbortSignal.any([signal, AbortSignal.timeout(45_000)]);
      for (const { role, choice } of changes) {
        try {
          const brain = await make(choice);
          brain.onUsage = spent;
          await usageFrom.run({ source: role }, () => probe(brain, until));
          brain.onUsage = active[role].brain.onUsage;
          next[role] = { choice, brain };
        } catch (error) {
          const reason = error instanceof Refused ? error.message : problem(error, until);
          throw new Refused(`没换，还是用原来的。${label[role]}试问失败，${reason}`);
        }
      }
      try { keep({ models: { main: next.main.choice, helper: next.helper.choice } }); }
      catch { throw new Refused("设置没写进去，还是用原来的。请检查数据目录能不能写。"); }
      active = next;
    } finally { saving = false; }
  }

  return {
    get brain() { return active.main.brain; },
    get sorter() { return active.helper.brain; },
    get researcher() { return real ? active.helper.brain : undefined; },
    models: {
      view: (): ModelView => ({ main: active.main.choice, helper: active.helper.choice, choices: choices(), keys: keys.view(), chatgpt: chatgpt.view(), voice: voice.view(), search: search.view(active.helper.brain.model.provider) }),
      source: search.source, voice,
      async search(body: Record<string, unknown>, signal: AbortSignal, keep: (change: { search: SearchChoice }) => void) {
        if (saving) throw new Refused("正在试问或试搜，等一下再改。");
        saving = true;
        try { await search.save(body, active.helper.brain, signal, keep); }
        finally { saving = false; }
      },
      connect, save, apiKeys, start: chatgpt.start, close: chatgpt.close,
      chatgpt(body: Record<string, unknown>) {
        if (saving) throw new Refused("还在试问模型，等它答完再改登录。");
        return chatgpt.act(body);
      },
    },
  };
}
