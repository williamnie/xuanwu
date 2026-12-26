import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { accessToken, api } from "./gmail.ts";
import { files } from "./mail.ts";
import type { GmailMessage } from "./map.ts";

try {
  const { ref, out_dir } = JSON.parse(await Bun.stdin.text());
  const { account, id, index } = JSON.parse(ref);
  const token = await accessToken();
  if (token.email !== account) throw new Error("账号变了");
  const path = `/users/me/messages/${encodeURIComponent(id)}`;
  const message = await api<GmailMessage>(path + "?format=full", token);
  const part = files(message)[index - 1];
  if (!part?.body || message.id !== id) throw new Error("没有这个附件");
  const body = part.body.attachmentId
    ? await api<{ data: string }>(`${path}/attachments/${encodeURIComponent(part.body.attachmentId)}`, token)
    : part.body;
  if (typeof body.data !== "string") throw new Error("没有拿到附件");
  const name = "file" + (/\.[a-z0-9]{1,10}$/i.exec(part.filename ?? "")?.[0] ?? "");
  writeFileSync(join(out_dir, name), Buffer.from(body.data, "base64url"), { flag: "wx", mode: 0o600 });
  console.log(JSON.stringify({ type: "file", path: name }));
} catch {
  console.error("没取到附件，请检查 Gmail 账号、网络和附件编号");
  process.exit(1);
}
