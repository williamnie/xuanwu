import { usageFrom } from "../usage.ts";
import type { openKeys } from "../apiKeys.ts";
import type { Brain } from "../model.ts";
import { hostedStep, withHosted } from "../packages/research.ts";
import { canHost, needsAddress, needsKey, searchProviders as providers, type SearchSettings, sourceOf, type WebSource } from "../packages/web.ts";
import { Refused } from "../turn.ts";

export type SearchChoice = Pick<SearchSettings, "provider" | "endpoint">;
type Keys = ReturnType<typeof openKeys>["search"];
type Provider = typeof providers[number];
const query = "维基百科 官网";

export interface SearchView {
  provider: Provider;
  problem?: string;
  canHost: boolean;
  saved: string[];
  env: boolean;
  hasAddress: boolean;
}

function address(value: unknown) {
  if (typeof value !== "string" || !value.trim()) throw new Refused("请先填搜索地址。");
  const raw = value.trim(), url = URL.parse(raw);
  if (!url || raw.length > 2048 || !/^https?:\/\//i.test(raw) || url.username || url.password || /[?#\\\s]/.test(raw)) {
    throw new Refused("请填 http 或 https 开头的搜索地址，别带账号、密钥或查询参数。");
  }
  return raw;
}

/** 只搜固定的词，不能带上主人的对话。模型说自己搜过不算，得有服务商发来的搜索记录。 */
async function probe(web: WebSource, helper: Brain, signal: AbortSignal) {
  if ("problem" in web) throw new Refused(web.problem);
  if ("search" in web) {
    const hits = await web.search(query, signal);
    if (!hits.some(hit => /^https?:\/\//i.test(hit.url))) throw new Refused("试搜没找到网页，请检查搜索服务。");
    return;
  }
  let searched = false;
  const answer = await usageFrom.run({ source: "helper" }, () => helper.runtime.completeSimple(helper.model, {
    messages: [{ role: "user", content: "请上网搜索“" + query + "”，只回一个网址。", timestamp: Date.now() }],
  }, {
    signal, reasoning: helper.thinking,
    onPayload: body => withHosted(body, web.hosted),
    onProviderStreamEvent: data => { if (hostedStep(data)?.[0] === "search") searched = true; },
  }));
  if (!searched || answer.stopReason !== "stop" || answer.errorMessage) throw new Refused("帮手没能用自带搜索，请检查模型或换一个搜索服务。");
}

/** 设置随用随读。只认密钥文件和环境变量，不把密钥放进设置或网页。 */
export function openSearch(read: () => SearchChoice | undefined, keys?: Keys) {
  const env = () => process.env.XUANWU_SEARCH_KEY?.trim();
  function resolve(choice: SearchChoice, helper: string, supplied?: string): WebSource {
    const id = providers.find(one => one === (choice.provider || "codex"));
    if (!id) return { id: "codex", problem: "还没配搜索。请到“模型”里重新选一个搜索服务。" };
    const endpoint = typeof choice.endpoint === "string" ? choice.endpoint.trim() || undefined : undefined;
    if (id !== "codex" && endpoint && (!/^https?:\/\//i.test(endpoint) || !URL.canParse(endpoint))) {
      return { id, problem: "还没配搜索。请在“模型”里检查搜索地址。" };
    }
    const old = keys?.get(id);
    const apiKey = needsKey(id) ? supplied || (old && old.endpoint === endpoint ? old.apiKey : env()) : undefined;
    if (needsKey(id) && !apiKey) return { id, problem: "还没配搜索。请到“模型”里填 " + (id === "brave" ? "Brave" : "Tavily") + " 的密钥。" };
    if (needsAddress(id) && !endpoint) return { id, problem: "还没配搜索。请到“模型”里填搜索地址。" };
    return sourceOf({ provider: id, endpoint, apiKey }, helper);
  }
  const source = (helper: string) => resolve(read() ?? {}, helper);
  function view(helper: string): SearchView {
    const choice = read() ?? {}, web = resolve(choice, helper);
    return { provider: web.id as Provider, problem: "problem" in web ? web.problem : undefined,
      canHost: canHost(helper), env: !!env(), hasAddress: !!choice.endpoint,
      saved: providers.filter(id => keys?.get(id)) };
  }

  async function save(body: Record<string, unknown>, helper: Brain, signal: AbortSignal, keep: (change: { search: SearchChoice }) => void) {
    const provider = providers.find(one => one === body.provider);
    if (!provider || !keys) throw new Refused("请从列表里选搜索服务。");
    const old = read(), same = old?.provider === provider;
    let endpoint: string | undefined, apiKey: string | undefined;
    if (body.apiKey !== undefined && body.apiKey !== "") {
      if (!needsKey(provider) || typeof body.apiKey !== "string" || !/^[!-~]{1,4096}$/.test(body.apiKey.trim())) throw new Refused("请检查搜索密钥，里面不能有空格。");
      apiKey = body.apiKey.trim();
    }
    if (needsAddress(provider)) endpoint = address(body.endpoint ?? (same ? old.endpoint : undefined));
    if (needsKey(provider)) {
      // 兼容原先手填的代理。改地址必须同时给新密钥，不能把已有密钥送去别处。
      const previous = same ? old.endpoint : keys.get(provider)?.endpoint;
      endpoint = body.endpoint === undefined ? previous : address(body.endpoint);
      if (endpoint !== previous && !apiKey) throw new Refused("换搜索地址时，请重新填密钥。");
    }
    if (endpoint && [apiKey, env(), ...providers.map(id => keys.get(id)?.apiKey)].some(key => key && endpoint.includes(key))) {
      throw new Refused("搜索地址里不能带密钥。");
    }
    const search = { provider, endpoint };
    const until = AbortSignal.any([signal, AbortSignal.timeout(45_000)]);
    try {
      until.throwIfAborted();
      await probe(resolve(search, helper.model.provider, apiKey), helper, until);
      until.throwIfAborted();
    } catch (error) {
      const why = until.aborted ? "等得太久或网页已断开。" : error instanceof Refused ? error.message
        : needsKey(provider) ? "请检查密钥和服务余额。" : needsAddress(provider) ? "请检查搜索地址和服务。" : "请检查帮手的登录和模型。";
      throw new Refused("没保存，试搜失败。" + why);
    }
    try {
      if (apiKey) keys.keep(provider, apiKey, endpoint, () => keep({ search }));
      else keep({ search });
    } catch { throw new Refused("没保存，请检查数据目录能不能写。"); }
  }
  return { view, source, save };
}
