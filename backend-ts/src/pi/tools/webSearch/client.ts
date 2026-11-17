export type WebSearchProvider = "tavily" | "brave" | "searxng" | "custom";
export type WebSearchSettings = { enabled: boolean; provider: WebSearchProvider; endpoint: string; apiKeyRef: string };
export type WebSearchResult = { title: string; url: string; snippet: string };
type SearchConfig = { provider: WebSearchProvider; endpoint?: string; apiKey?: string };

/** endpoint overrides also allow local proxies and offline provider contract tests. */
export async function searchWeb(config: SearchConfig, query: string, limit = 10): Promise<WebSearchResult[]> {
  const endpoint = config.endpoint || (config.provider === "tavily" ? "https://api.tavily.com/search"
    : config.provider === "brave" ? "https://api.search.brave.com/res/v1/web/search" : "");
  if (!endpoint) throw new Error("web search endpoint is required");
  const url = new URL(config.provider === "searxng" ? `${endpoint.replace(/\/+$/, "")}/search` : endpoint);
  if (!["http:", "https:"].includes(url.protocol)) throw new Error("web search endpoint must use HTTP or HTTPS");
  const headers = new Headers();
  const init: RequestInit = { headers, signal: AbortSignal.timeout(15_000), redirect: "error" };
  if (config.provider === "tavily") {
    init.method = "POST";
    headers.set("content-type", "application/json");
    init.body = JSON.stringify({ query, api_key: config.apiKey ?? "", max_results: limit });
  } else {
    url.searchParams.set("q", query);
    if (config.provider === "brave") {
      headers.set("X-Subscription-Token", config.apiKey ?? "");
      url.searchParams.set("count", String(limit));
    }
    else url.searchParams.set("format", "json");
  }
  const response = await fetch(url, init);
  if (!response.ok) throw new Error(await response.text());
  const body = await response.json() as { results?: unknown; web?: { results?: unknown } };
  const results = config.provider === "brave" ? body.web?.results ?? [] : body.results;
  if (!Array.isArray(results)) throw new Error("invalid web search results");
  return results.map((item: Record<string, unknown>) => ({
    title: String(item.title ?? ""), url: String(item.url ?? ""),
    snippet: String((config.provider === "brave" ? item.description : item.content) ?? "")
  }));
}
