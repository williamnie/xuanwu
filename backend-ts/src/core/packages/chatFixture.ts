import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const PNG = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==", "base64");

/** 假的 dws：live-<范围> 里写一行就是来了一条；history-<会话> 是能翻到的记录；其余开关都是一个文件。 */
export function fakeDws(oldPath: string | undefined) {
  const dir = mkdtempSync(join(tmpdir(), "xuanwu-chat-"));
  const at = (name: string) => join(dir, name);
  mkdirSync(at("bin"));
  for (const kind of ["at-me", "all-direct", "all-group"]) writeFileSync(at(`live-${kind}`), "");
  writeFileSync(at("bin/dws"), `#!/bin/bash
D='${dir}'
[ "$1" = "--profile" ] && shift 2
case "$1 $2" in
  "version ") [ -e $D/slow-start ] && { rm $D/slow-start; exit 3; }; [ -e $D/broken ] && { echo "坏了" >&2; exit 3; }; echo 1.0 ;;
  "auth status") if [ -e $D/logged-out ]; then echo '{"authenticated":false}'; elif [ -e $D/watch-account ]; then echo '{"authenticated":true,"corp_id":"fake-org","user_id":"fake-user"}'; else echo '{"authenticated":true}'; fi ;;
  "event +listen-im")
    echo "$4" >> $D/listens
    tail -n +1 -f "$D/live-$4" & T=$!
    trap 'kill $T; exit 0' TERM
    while kill -0 $T 2>/dev/null; do [ -e $D/drop ] && { kill $T; exit 1; }; sleep 0.02; done ;;
  "chat +conversation-info") echo '{"success":true,"result":{"conversationInfo":{"title":"项目群"}}}' ;;
  "chat +chat-messages")
    K="\${3#*=}"; echo "$@" >> $D/history-args
    [ -e "$D/history-fail-$K" ] && { echo '{"code":"Forbidden","message":"没有权限"}'; exit 1; }
    [ -e "$D/many" ] && { bun $D/page.js "$@"; exit 0; }
    [ -e "$D/history-slow" ] && { R="$(cat "$D/history-$K" 2>/dev/null || echo '{"messages":[]}')"; sleep 0.8; echo "$R"; exit 0; }
    [ -e "$D/history-$K" ] && cat "$D/history-$K" || echo '{"messages":[]}' ;;
  "chat +messages-mget") for a in "$@"; do case "$a" in --msg-ids=*) echo "$a" >> $D/media-args ;; esac; done; cp $D/pic.png ./截图.png; echo '{}' ;;
  "chat message")
    printf '%s\\n' "$@" >> $D/sent; echo --- >> $D/sent
    [ -e $D/send-hang ] && kill -9 $$
    [ -e $D/send-fail ] && { echo '{"success":false,"code":"Denied","message":"不是好友"}'; exit 1; }
    echo '{"result":{"messageId":"sent-1"}}' ;;
  "doc read") printf '%s\\n' "$@" >> $D/doc-args
    [ -e $D/doc-denied ] && { echo '{"error":{"message":"没有阅读权限"}}' >&2; exit 1; }
    [ -e $D/doc-long ] && { bun -e 'process.stdout.write(JSON.stringify({ success: true, title: "长的", markdown: "字".repeat(30000) + "结尾" }))'; exit 0; }
    echo '{"docUrl":"https://alidocs.dingtalk.com/i/nodes/abc","logId":"log-1","markdown":"# 说明\\n第 2 节 回调地址换成 /v2/callback","nodeId":"abc","success":true,"title":"对接指南"}' ;;
  "doc search") printf '%s\\n' "$@" >> $D/doc-args; echo '{"documents":[{"name":"对接指南","docUrl":"https://alidocs.dingtalk.com/i/nodes/abc","nodeId":"abc","creatorUid":"u-9"}],"hasMore":true,"logId":"log-2","nextPageToken":"tok","success":true}' ;;
  "contact user") case "$3" in
    get-by-open-dingtalk-id) echo '{"result":{"userId":"u-zhang"}}' ;;
    get) echo '{"result":[{"userId":"u-zhang","name":"张三","title":"后端工程师","deptList":[{"deptId":1,"deptName":"交付组"}]}]}' ;;
    get-self) echo x >> $D/directory; [ -e $D/directory-fail ] && exit 1; echo '{"result":[{"userId":"u-me","name":"小北","deptList":[{"deptId":1,"deptName":"交付组"}]}]}' ;;
    *) echo '{}' ;; esac ;;
  *) echo '{}' ;;
esac
`);
  chmodSync(at("bin/dws"), 0o755);
  writeFileSync(at("page.js"), `const arg = name => process.argv.find(one => one.startsWith("--" + name + "=")).split("=")[1];
const rows = JSON.parse(await Bun.file(${JSON.stringify(at("many"))}).text()).filter(row => row.createTime >= Date.parse(arg("start")) && row.createTime < Date.parse(arg("end")));
console.log(JSON.stringify({ messages: rows.reverse().slice(0, Number(arg("max-results"))) }));`);
  writeFileSync(at("pic.png"), PNG);
  process.env.PATH = `${at("bin")}:${oldPath}`;
  return {
    dir, at,
    flag(name: string, on = true) { if (on) writeFileSync(at(name), ""); else rmSync(at(name), { force: true }); },
    lines: (name: string) => existsSync(at(name)) ? readFileSync(at(name), "utf8").trim().split("\n") : [],
    remove: () => rmSync(dir, { recursive: true, force: true }),
  };
}
