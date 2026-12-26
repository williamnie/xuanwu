/** 主人要翻的信，不推进收信游标。所有查询都从 stdin 读。 */
import { accessToken, api } from "./gmail.ts";
import { mailEvent } from "./mail.ts";
import { type GmailMessage, selfAddresses, settingList } from "./map.ts";

try {
  const request = JSON.parse(await Bun.stdin.text());
  const token = await accessToken();
  if (request.account && token.email !== request.account) throw new Error("账号变了");
  const selves = selfAddresses(token.email, settingList(process.env.GMAIL_SELF_ADDRESSES));
  const show = (message: GmailMessage) => {
    const result = mailEvent(message, selves);
    if (result.kind === "event") console.log(JSON.stringify(result.line));
  };
  if (request.thread) {
    const thread = await api<{ messages: GmailMessage[] }>(`/users/me/threads/${encodeURIComponent(request.thread)}?format=full`, token);
    for (const message of thread.messages) if (message.threadId === request.thread) show(message);
  } else {
    const params = new URLSearchParams({ q: request.query, maxResults: "20" });
    const page = await api<{ messages?: { id: string }[] }>(`/users/me/messages?${params}`, token);
    for (const { id } of page.messages ?? []) show(await api<GmailMessage>(`/users/me/messages/${encodeURIComponent(id)}?format=full`, token));
  }
} catch {
  console.error("没查到，请检查 Gmail 登录和网络");
  process.exit(1);
}
