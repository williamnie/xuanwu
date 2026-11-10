/**
 * 钉钉插件 directory（personal-agent-experience 10.5）：stdin 一行 `{keys: [openDingTalkId…]}`（最多 20 个）→
 * 查通讯录，stdout 写 `{"type":"self", …}` 一行（你自己）和每个查到的人 `{"type":"person","key":"<openDingTalkId>", …}`。
 *
 * openDingTalkId 先换 userId（`dws contact user get-by-open-dingtalk-id`），再批量取详情（`dws contact user get --ids`）。
 * 单个人查不到不算失败；一个都查不到（多半是没授权通讯录）退出码 1。
 */
import { directoryPerson, findString, personNodes, selfArgs, userDetailArgs, userIdArgs } from "./directoryMap.ts";
import { dwsErrorSummary, groupInfoArgs, groupTitleFromInfo, settingList } from "./map.ts";

const input = (await new Response(Bun.stdin.stream()).text()).trim();
let keys: string[];
let groups: string[];
try {
  const parsed = JSON.parse(input.split("\n")[0] ?? "{}") as { keys?: unknown; groups?: unknown };
  const blocked = settingList(process.env.DWS_BLOCKED_CHATS);
  groups = Array.isArray(parsed.groups) ? parsed.groups.filter((key): key is string => typeof key === "string" && !blocked.includes(key)).slice(0, 20) : [];
  keys = Array.isArray(parsed.keys) ? parsed.keys.filter((key): key is string => typeof key === "string" && key.trim() !== "").slice(0, 20) : [];
} catch (caught) {
  process.stderr.write(`dingtalk directory: ${caught instanceof Error ? caught.message : String(caught)}\n`);
  process.exit(2);
}

async function dws(args: string[]): Promise<{ ok: true; json: unknown } | { ok: false; error: string }> {
  const proc = Bun.spawn(["dws", ...args], { stdin: "ignore", stdout: "pipe", stderr: "pipe" });
  const [stdout, stderr, code] = await Promise.all([new Response(proc.stdout).text(), new Response(proc.stderr).text(), proc.exited]);
  if (code !== 0) return { ok: false, error: dwsErrorSummary(stderr, stdout, code) };
  try { return { ok: true, json: JSON.parse(stdout) }; } catch { return { ok: false, error: "dws 输出不是 JSON" }; }
}

let written = 0;
let lastError = "";
for (const key of groups) {
  try {
    const entry = await dws([...groupInfoArgs(key), "--timeout", "3"]);
    const name = entry.ok ? groupTitleFromInfo(entry.json) : "";
    if (name) { process.stdout.write(`${JSON.stringify({ type: "group", key, name })}\n`); written++; }
  } catch { /* 一个群不可读不影响其他群或成员。 */ }
}
const self = await dws(selfArgs());
if (self.ok) {
  const person = directoryPerson(personNodes(self.json)[0] ?? self.json);
  if (person.user_id) { process.stdout.write(`${JSON.stringify({ type: "self", ...person })}\n`); written++; }
} else lastError = self.error;

const userIdByKey = new Map<string, string>();
for (const key of keys) {
  try {
    const result = await dws(userIdArgs(key));
    if (!result.ok) { lastError = result.error; continue; }
    const userId = findString(result.json, ["userId", "user_id", "userid"]);
    if (userId) userIdByKey.set(key, userId);
  } catch (caught) {
    lastError = caught instanceof Error ? caught.message : String(caught);
  }
}
if (userIdByKey.size) {
  const result = await dws(userDetailArgs([...new Set(userIdByKey.values())]));
  if (result.ok) {
    const byUserId = new Map(personNodes(result.json).map((node) => directoryPerson(node)).filter((person) => person.user_id).map((person) => [person.user_id, person]));
    for (const [key, userId] of userIdByKey) {
      const person = byUserId.get(userId) ?? { user_id: userId, name: "", title: "", departments: [], manager_user_id: "" };
      process.stdout.write(`${JSON.stringify({ type: "person", key, ...person })}\n`);
      written++;
    }
  } else lastError = result.error;
}
if (written === 0) {
  process.stderr.write(`${lastError || "通讯录里查不到"}\n`);
  process.exit(1);
}
