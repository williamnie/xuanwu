import { expect, test } from "bun:test";

for (const ok of [true, false]) {
  test(`weapon smoke exits ${ok ? 0 : 1} for detail.ok=${ok}`, async () => {
    let reads = 0;
    const server = Bun.serve({ port: 0, fetch(request) {
      if (new URL(request.url).pathname.endsWith('/events')) {
        return Response.json({ events: reads++ ? [{ id: 1, subject_ref: 'skill:fixture', detail: { ok } }] : [] });
      }
      return new Response('data: {"text":"done"}\n');
    } });
    try {
      const child = Bun.spawn([process.execPath, `${import.meta.dir}/pi-weapon-smoke.ts`, '--say', 'fixture', '--expect', 'fixture'], {
        env: { ...process.env, XUANWU_HUB_URL: `http://127.0.0.1:${server.port}`, XUANWU_HUB_TOKEN: '' }, stdout: 'pipe', stderr: 'pipe',
      });
      const output = await new Response(child.stdout).text();
      expect(await child.exited).toBe(ok ? 0 : 1);
      expect(output).toContain(ok ? '用上了' : '调用了但失败');
    } finally { server.stop(true); }
  });
}
