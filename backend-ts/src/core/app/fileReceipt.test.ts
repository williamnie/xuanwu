import { afterEach, expect, test } from "bun:test";
import { mkdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fauxAssistantMessage as say, fauxToolCall as call, getCurrentTools } from "@earendil-works/pi-ai";
import { closeWeb, lab, openWeb, talk } from "../exam/web.ts";
import { filesPackage } from "../packages/files.ts";
import { feedOf } from "./feed.ts";

afterEach(closeWeb);

test("写文件和替换文件的回执用点头时的语言，路径、正文、模型回执和历史原样保留", async () => {
  const web = await openWeb();
  const { core } = lab!;
  const home = join(web.dir, "home"), work = join(web.dir, "work");
  mkdirSync(home);
  mkdirSync(work, { recursive: true });
  core.plug(filesPackage({ home, work, backup: join(home, "backup"), rules: () => ({}) }));
  const path = "~/Docs/写好了 {0} $&.txt";
  const saved: string[] = [];
  for (const [index, language] of ["en", "zh", "en"].entries()) {
    const text = "原文 改好了，原来的留在 $& {0} " + index;
    // 审批回信要明确处理是否回话，不能让旧回信拿走下一封信的写入。
    const writes: unknown[] = [];
    web.add(context => {
      const turn = core.loop.current;
      writes.push({ from: turn?.from, name: turn?.name, body: turn?.mails.map(mail => mail.body),
        offered: getCurrentTools(context.messages).some(tool => tool.name === "write_file") });
      return say([call("write_file", { path, text })], { stopReason: "toolUse" });
    }, say(""), say(""),
      say([call("tell_owner", { reply: "just_fyi", when: "skip" })], { stopReason: "toolUse" }), say(""));
    await web.post("world", { kind: "message", name: "Sam", text: "Write " + index });
    await core.idle();
    expect(writes).toEqual([{ from: "other", name: "Sam", body: ["Write " + index], offered: true }]);
    const [card] = (await web.state()).waiting;
    expect(card.kind).toBe("card");
    await web.post("language", { language });
    expect((await web.post("card", { ref: card.ref, ok: true })).ok).toBe(true);
    await core.idle();
    expect(readFileSync(join(home, path.slice(2)), "utf8")).toBe(text);
    const state = await web.state();
    const lines = talk(state, "system");
    expect(lines.slice(0, -1)).toEqual(saved);
    const line = lines.at(-1)!;
    saved.push(line);
    expect(line).toContain(path);
    expect(line).toContain(text);
    expect(feedOf(core, 0).items.filter(i => i.type === "message").map(i => i.text)).toEqual(saved);
    const raw = core.journal.receiptOf(Number(card.ref.slice(1)));
    expect(raw).toStartWith(path + (index ? " 改好了，原来的留在 " : " 写好了"));
    if (language === "zh") expect(line).toContain(raw);
    else {
      const backup = index ? raw.slice((path + " 改好了，原来的留在 ").length) : "";
      if (index) expect(line).toContain(backup);
      const log = state.journal.find(row => row.tone === "ok" && row.text.includes(card.ref))!.text;
      for (const message of [line, log]) {
        expect(message.replace(backup, "").replaceAll(path, "").replace(text, "")).not.toMatch(/\p{Script=Han}/u);
      }
      expect(line).toMatch(index ? /backup/i : /wrote|written|saved/i);
    }
  }
});
