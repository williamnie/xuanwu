import { embeddedImage } from "../../../backend-ts/src/app/sessionPresentation.ts";
export { withoutMemoryCitation as assistantMessage } from "../../../backend-ts/src/app/sessionPresentation.ts";

export type MessageFile = { name: string; kind: "file" | "image"; id?: string; preview?: string };
export type MessageContent = { text: string; files: MessageFile[] };

const imageName = /\.(?:png|jpe?g|gif|webp|bmp|heic|avif|tiff?|svg)$/i;

// 只拆已知的消息外壳。普通 Markdown 标题、代码示例和正文里的路径按原样显示。
export function userMessage(raw: string, previews: string[] = []): MessageContent {
  let text = raw.replace(/\r\n?/g, "\n");
  const files: MessageFile[] = [];
  let images = 0;
  function add(name: string, image = imageName.test(name)) {
    if (image) {
      images++;
      if (!name || /^codex-clipboard-/i.test(name)) name = "图片 " + images;
    }
    const preview = image && previews[images - 1];
    files.push({ name, kind: image ? "image" : "file", ...(embeddedImage(preview) ? { preview } : {}) });
  }

  if (/^\s*#{0,6}[ \t]*(?:Files mentioned by the user|Context from my IDE):[ \t]*\n/i.test(text)) {
    const request = /^[ \t]*#{0,6}[ \t]*My request(?: for Codex)?:[ \t]*$/im.exec(text);
    if (request) {
      const context = text.slice(0, request.index);
      const list = context.split(/^[ \t]*#{0,6}[ \t]*Files mentioned by the user:[ \t]*$/im)[1];
      if (list) {
        for (const entry of list.matchAll(
          /^(?:#+[ \t]+)?(.+?):[ \t]*\n?[ \t]*(?:[a-z]:)?[\\/][^\n]+(?:\n(Image attachment: true))?/gim,
        )) {
          const name = entry[1].split(/[\\/]/).pop()!;
          add(name, !!entry[2] || imageName.test(name));
        }
      }
      text = text.slice(request.index + request[0].length).trim();
    }
  }

  // 会话记录有时只剩图片的结束标签。文件清单里已经有的图不要重复列。
  const lines = text.split("\n");
  let markers = 0;
  while (lines.length) {
    const line = lines.at(-1)!.trim();
    if (!line) {
      lines.pop();
      continue;
    }
    if (/^<\/image>$/i.test(line)) markers++;
    else if (!/^<image name="Image #\d+"(?: path="[^"]*")?>$/i.test(line)) break;
    lines.pop();
  }
  // 旧中枢的回执是文件名，原电脑的历史记录可能是带大小和路径的文件说明。
  const attachments: { name: string; image: boolean }[] = [];
  while (lines.length) {
    const match = /^附件：(.+?)(?:（(图片|文件)，[\d.]+ [KM]B）)?$/.exec(lines.at(-1)!);
    if (!match || (!match[2] && !/\.[\w-]{1,12}$/.test(match[1]))) break;
    const name = match[1].split(/[\\/]/).pop()!;
    attachments.push({ name, image: match[2] ? match[2] === "图片" : imageName.test(name) });
    lines.pop();
  }
  for (const file of attachments.reverse()) add(file.name, file.image);
  while (images < Math.max(markers, previews.length)) add("", true);
  return { text: files.length ? lines.join("\n").trimEnd() : text, files };
}
