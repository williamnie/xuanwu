import { expect, test } from "bun:test";
import { rmSync } from "node:fs";
import { issueFixture } from "./issueFixture.ts";

for (const then of ["push", "deploy"]) test(`${then} 中途没额度时保留现场，恢复额度不自动重复发，主人重新确认才继续`, async () => {
  const dirs: string[] = [], lab = await issueFixture(dirs);
  try {
    await lab.plan({ then });
    await lab.drag([1], "queued");
    await lab.bench.pass(6);
    await lab.finish("J1", false, "usage_limit_reached");
    await lab.bench.pass(3600);
    expect(lab.jobs.size).toBe(1);
    expect(lab.at(1)).toBe("needs_user");
    await lab.drag([1], "queued");
    expect(lab.bench.core.gate.open()[0].state).toBe("counting");
    expect(lab.jobs.size).toBe(1);
    await lab.bench.pass(6);
    expect(lab.jobs.get("J2")?.args).toMatchObject({ then });
  } finally {
    lab.bench.dispose();
    for (const dir of dirs) rmSync(dir, { recursive: true, force: true });
  }
});
