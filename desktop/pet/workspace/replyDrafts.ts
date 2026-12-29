import { sendKey } from "../../../backend-ts/src/core/web/sendKey.ts";
import { ui } from "./ui.ts";

// 引用只在发出时加到正文里。切换任务时文字、附件和重试编号一起切换。
export function replyDrafts<T>(makeFiles: () => T) {
  function create(ref: string) {
    const key = sendKey();
    // 原样重试时，语言切换也不能让同一条消息变成两次请求。
    let prefix: string | undefined;
    return {
      ref, text: "", error: "", files: makeFiles(),
      request(text: string, files: string[]) {
        prefix ??= ref ? ui("关于 ", "Regarding ") + ref + "\n" : "";
        const body = { text: prefix + text.trim(), files };
        return { ...body, key: key.of(JSON.stringify(body)) };
      },
      sent() { key.sent(); prefix = undefined; },
    };
  }
  const drafts = new Map<string, ReturnType<typeof create>>();
  return {
    open(ref: string) {
      const draft = drafts.get(ref) ?? create(ref);
      drafts.set(ref, draft);
      return draft;
    },
    clear(ref: string) { drafts.delete(ref); },
  };
}
