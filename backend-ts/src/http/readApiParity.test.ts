import { afterEach, expect, setSystemTime, spyOn, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createDefaultRouter } from "./server.ts";
import { seedReadApiDatabase } from "../testing/readApiFixture.ts";
const roots: string[] = [];
afterEach(() => { setSystemTime(); while (roots.length) rmSync(roots.pop()!, { recursive: true, force: true }); });
const attentionPaths = ["/api/issues?projectId=read&status=done", "/api/command-center/inbox",
  "/api/command-center/summary?sections=attention&limit=25", "/api/app/feed"];
const paths = ["/api/system/delivery-effectiveness", "/api/works/xw%3Awork%3Aissues%3A4/timeline", "/api/evidence",
  "/api/pi/activity", "/api/pi/actions", "/api/pi/audit-events", "/api/pi/heartbeat-timeline", ...attentionPaths];
for (const path of paths) test(`read JSON parity ${path}`, async () => {
  setSystemTime(new Date("2026-11-07T00:00:00.000Z"));
  const dir = mkdtempSync(join(tmpdir(), "read-api-parity-")); roots.push(dir);
  const db = await seedReadApiDatabase(dir, 4, 128, attentionPaths.includes(path) ? 4 : 0);
  try {
    const router = createDefaultRouter({ database: db });
    // Freeze only the measured elapsed time; JSON keys, array order and all persisted values are compared verbatim.
    const time = spyOn(performance, "now").mockReturnValue(0);
    try {
      const response = await router.handle(new Request(`http://localhost${path}`));
      expect(response.status).toBe(200);
      expect(await response.text()).toMatchSnapshot();
    } finally { time.mockRestore(); }
  } finally { db.close(); }
});
