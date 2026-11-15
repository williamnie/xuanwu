import { expect, test } from "bun:test";

for (const provider of ["tavily", "brave", "searxng", "custom"] as const) {
  test(`web search ${provider} request and normalized results`, async () => {
    const { searchWeb } = await import("./client.ts");
    let received: { url: string; method: string; headers: Headers } | undefined;
    let payload: unknown;
    const server = Bun.serve({ port: 0, hostname: "127.0.0.1", async fetch(request) {
      received = { url: request.url, method: request.method, headers: new Headers(request.headers) };
      if (request.method === "POST") payload = await request.json();
      return Response.json(provider === "brave"
        ? { web: { results: [{ title: "Title", url: "https://example.com", description: "Snippet" }] } }
        : { results: [{ title: "Title", url: "https://example.com", content: "Snippet" }] });
    } });
    try {
      expect(await searchWeb({ provider, endpoint: `${server.url}proxy`, apiKey: "fixture-key" }, "xuanwu"))
        .toEqual([{ title: "Title", url: "https://example.com", snippet: "Snippet" }]);
      expect(received).toBeDefined();
      if (provider === "tavily") {
        expect(received!.method).toBe("POST");
        expect(payload).toMatchObject({ query: "xuanwu", api_key: "fixture-key" });
      } else {
        const url = new URL(received!.url);
        expect(url.searchParams.get("q")).toBe("xuanwu");
        if (provider === "brave") expect(received!.headers.get("X-Subscription-Token")).toBe("fixture-key");
        else {
          expect(url.searchParams.get("format")).toBe("json");
          expect(url.pathname).toBe(provider === "custom" ? "/proxy" : "/proxy/search");
        }
      }
    } finally { server.stop(true); }
  });
}

test("web search preserves provider error body", async () => {
  const { searchWeb } = await import("./client.ts");
  const server = Bun.serve({ port: 0, hostname: "127.0.0.1", fetch: () => new Response('quota exceeded 原文', { status: 429 }) });
  try {
    await expect(searchWeb({ provider: "custom", endpoint: server.url.href }, "xuanwu")).rejects.toThrow("quota exceeded 原文");
  } finally { server.stop(true); }
});
