/** 后台回合里「以后都允许」的边界：只有逐个参数核对过、确实只读一个本机文件的命令才不用再问（ADR-XW-0104 §8）。 */
import { afterEach, describe, expect, test } from "bun:test";
import { existsSync } from "node:fs";
import { chmod, mkdir, mkdtemp, realpath, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openDatabase, type RunnerDatabase } from "../../db/database.ts";
import { ensureDefaultPiAgent } from "../../db/defaultPiAgent.ts";
import { createPiConversation, listPiActions } from "../../db/repositories/pi.ts";
import { resolvePiActionDecision } from "../../http/pi/piActionDecision.ts";
import { conversationAuthorization } from "../../http/pi/piConversationAuthorization.ts";
import { PI_RUNNER_CHAT_ACTIONS } from "../../http/pi/piRuntime.ts";
import { projectAppFeed } from "../../app/feedProjection.ts";
import { commandCenterSectionReaders } from "../../http/work/commandCenterApi.ts";
import { useDatabaseCleanup } from "../../testing/harness.ts";
import { backgroundAuthorization } from "../brain/brainTurn.ts";
import { normalizeHostShellRequest } from "./hostShell.ts";
import { grantHostShellProgram, revokeHostShellProgram } from "./hostShellAllow.ts";
import { runHostShellTool } from "./hostShellTool.ts";
import { verifiedLocalRead } from "./hostShellVerifiedRead.ts";

const trackDatabase = useDatabaseCleanup();
const roots: string[] = [];
afterEach(async () => { for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true }); });

const ZIP = "UEsDBBQAAAAAANW5l12sKpPYAgAAAAIAAAAFAAAAYS50eHRoaVBLAQIUAxQAAAAAANW5l12sKpPYAgAAAAIAAAAFAAAAAAAAAAAAAACAAQAAAABhLnR4dFBLBQYAAAAAAQABADMAAAAlAAAAAAA=";
const MOV = Buffer.from("\0\0\0\x14ftypqt  \0\0\0\0qt  ", "latin1");
/** 2026-12-23 #396 里反复要批准的两条，只换了文件名。 */
const UNZIP = "unzip -l './downloads/完整版.zip'";
const FFPROBE = "ffprobe -v error -show_entries format=duration:stream=codec_name,width,height -of default=noprint_wrappers=1 './downloads/录屏 14.20.46.mov'";

async function files() {
  const root = await realpath(await mkdtemp(join(tmpdir(), "xw-verified-read-")));
  roots.push(root);
  const dir = join(root, "downloads");
  await mkdir(dir);
  await writeFile(join(dir, "完整版.zip"), Buffer.from(ZIP, "base64"));
  await writeFile(join(dir, "录屏 14.20.46.mov"), MOV);
  await writeFile(join(dir, "notes.txt"), "one\ntwo\nthree\n");
  await writeFile(join(dir, "list.mov"), "#EXTM3U\n#EXTINF:1,\nhttp://example.com/a.ts\n");
  await writeFile(join(dir, "clip:1.mov"), MOV);
  await writeFile(join(root, ".env"), "KEY=1\n");
  await symlink(join(root, ".env"), join(dir, "plain.txt"));
  for (const name of ["locked.mov", "locked.txt"]) { await writeFile(join(dir, name), MOV); await chmod(join(dir, name), 0o000); }
  return root;
}
const verify = (cwd: string, command: string) => verifiedLocalRead(normalizeHostShellRequest({ command, cwd }));

describe("what counts as a verified local read", () => {
  test("the two commands from #396 and a line range; they run as a fixed program on the resolved file", async () => {
    const root = await files();
    const has = (name: string) => ["/usr/bin", "/bin", "/opt/homebrew/bin", "/usr/local/bin"].some((dir) => existsSync(`${dir}/${name}`));
    expect(verify(root, "sed -n '2,3p' downloads/notes.txt")).toEqual({ program: "sed", argv: [expect.stringMatching(/^\/(usr\/)?bin\/sed$/), "-n", "2,3p", join(root, "downloads/notes.txt")] });
    if (has("unzip")) expect(verify(root, UNZIP)?.argv.slice(1)).toEqual(["-l", join(root, "downloads/完整版.zip")]);
    if (has("ffprobe")) expect(verify(root, FFPROBE)?.argv.at(-1)).toBe(join(root, "downloads/录屏 14.20.46.mov"));
    if (has("ffprobe")) expect(verify(root, FFPROBE)?.argv.slice(-3, -1)).toEqual(["-protocol_whitelist", "file"]);
  });

  test("everything else still needs approval", async () => {
    const root = await files();
    for (const command of [
      // 会写、会覆盖、会执行
      "unzip ./downloads/完整版.zip", "unzip -o ./downloads/完整版.zip", "unzip -l ./downloads/完整版.zip -d /tmp/x", "unzip -p ./downloads/完整版.zip", "unzip -lo ./downloads/完整版.zip",
      "sed -i '1d' downloads/notes.txt", "sed -n '1w /tmp/x' downloads/notes.txt", "sed -n '1e id' downloads/notes.txt", "sed -n '1,2p;w x' downloads/notes.txt", "sed -n -i '1p' downloads/notes.txt",
      "sed -n '1p' downloads/notes.txt -i", "ffprobe -report ./downloads/a.mov", "ffprobe -o out.json './downloads/录屏 14.20.46.mov'", "ffprobe './downloads/录屏 14.20.46.mov' -report",
      // 连网、别的协议、会再去开别的文件的清单
      "ffprobe https://example.com/a.mp4", "ffprobe -i http://example.com/a.mp4", "ffprobe 'concat:a.mov|b.mov'", "ffprobe file:downloads/a.mov", "ffprobe -f lavfi 'movie=a.mov'",
      "ffprobe -protocol_whitelist file,http './downloads/录屏 14.20.46.mov'", "ffprobe ./downloads/list.mov", "ffprobe ./downloads/clip:1.mov", "ffprobe ./downloads/notes.txt",
      // 连起来的、读凭据的、不存在的、不是文件的、别处的同名程序
      `${UNZIP} && rm -rf x`, `${UNZIP} | sh`, `${UNZIP}; id`, `${UNZIP} > out`, "unzip -l $(ls)", "sed -n '1p' .env", "sed -n '1p' downloads/plain.txt", "sed -n '1p' ~/.xuanwu/hub_auth_token",
      "unzip -l ./downloads/missing.zip", ...(process.getuid?.() === 0 ? [] : ["ffprobe ./downloads/locked.mov", "sed -n '1p' ./downloads/locked.txt"]), "sed -n '1p' downloads", "/tmp/evil/unzip -l ./downloads/完整版.zip", "./unzip -l ./downloads/完整版.zip", "~/.local/bin/unzip -l ./downloads/完整版.zip",
      "unzip", "unzip -l", "ffprobe", "ffprobe -v", "sed -n 1p", "mkdir x", "constructor -l x", "LD_PRELOAD=x unzip -l ./downloads/完整版.zip"
    ]) expect([command, verify(root, command)]).toEqual([command, undefined]);
  });
});

describe("standing grants in a background turn", () => {
  async function background() {
    const root = await files();
    const db = await openDatabase({ stateDir: join(root, "state") }).then(trackDatabase);
    ensureDefaultPiAgent(db);
    createPiConversation(db, { id: "xuanwu-matter-1", pi_agent_id: "runner-default", pi_session_id: "m1", session_file: join(root, "c.jsonl") });
    const authorization = backgroundAuthorization(conversationAuthorization(false, undefined, PI_RUNNER_CHAT_ACTIONS));
    const run = (command: string) => runHostShellTool(db, { authorization, conversationID: "xuanwu-matter-1", source: "pi_main" }, { command, cwd: root, reason: "看文件" });
    return { db, root, run };
  }
  const SED = "sed -n '2,2p' downloads/notes.txt";
  const readAttention = (db: RunnerDatabase) => commandCenterSectionReaders(db).attention({ limit: 100, now: new Date() });
  const pending = (db: RunnerDatabase) => listPiActions(db, {}).filter((action) => action.status === "pending");
  const buttons = (db: RunnerDatabase, id: string) => {
    const item = projectAppFeed(db).page.items.find((entry) => entry.type === "card" && entry.card.id === `action:${id}`);
    return item?.type === "card" ? item.card.secondary.map((button) => button.decision) : undefined;
  };

  test("asks once, and after \"Always allow\" the same kind of read never asks again", async () => {
    const { db, run } = await background();
    expect(await run(SED)).toMatchObject({ mode: "approval", status: "waiting_for_owner" });
    const card = pending(db)[0]!;
    expect(buttons(db, card.id)).toContain("approve_always");
    expect(JSON.stringify(readAttention(db))).toContain("\"always_allow_program\":\"sed\"");
    await resolvePiActionDecision({ database: db }, { actionID: card.id, decision: "approve_always", actor: "user" });
    expect(await run("sed -n '3p' downloads/notes.txt")).toMatchObject({ mode: "always_allowed", program: "sed", exit_code: 0, stdout: "three\n" });
    expect(pending(db)).toEqual([]);
    expect(listPiActions(db, {}).filter((action) => action.action_type === "host.shell_read").map((action) => action.status)).toEqual(["completed"]);
    revokeHostShellProgram(db, "sed");
    expect(await run(SED)).toMatchObject({ mode: "approval", status: "waiting_for_owner" });
  });

  test("a one-off approval grants nothing", async () => {
    const { db, run } = await background();
    await run(SED);
    await resolvePiActionDecision({ database: db }, { actionID: pending(db)[0]!.id, decision: "approve", actor: "user" });
    expect(await run("sed -n '3p' downloads/notes.txt")).toMatchObject({ mode: "approval", status: "waiting_for_owner" });
  });

  test("the grant does not cover writing with the same program, and that card offers no button that would do nothing", async () => {
    const { db, root, run } = await background();
    for (const program of ["sed", "unzip", "mkdir"]) grantHostShellProgram(db, { program, grantedBy: "user", example: "x" });
    for (const command of ["sed -i '1d' downloads/notes.txt", "unzip -o ./downloads/完整版.zip", `mkdir ${root}/made`, "bun test"]) {
      const result = await run(command);
      expect([command, result]).toMatchObject([command, { mode: "approval", status: "waiting_for_owner" }]);
      expect([command, buttons(db, String(result.action_id))]).toEqual([command, expect.not.arrayContaining(["approve_always"])]);
      await expect(resolvePiActionDecision({ database: db }, { actionID: String(result.action_id), decision: "approve_always", actor: "user" })).rejects.toThrow();
    }
    expect(JSON.stringify(readAttention(db))).not.toContain("always_allow_program");
    expect(existsSync(join(root, "made"))).toBe(false);
    expect(pending(db)).toHaveLength(4);
  });
});
