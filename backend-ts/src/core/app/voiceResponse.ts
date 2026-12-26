import { Refused } from "../turn.ts";

const mediaType = (response: Response) => response.headers.get("content-type")?.split(";")[0].trim().toLowerCase();

export async function transcript(response: Response, apiKey: string): Promise<string> {
  const type = mediaType(response);
  const invalid = new Refused("识别服务没有返回正常的文字。");
  if (type !== "application/json" && type !== "text/plain") throw invalid;
  try {
    const raw = new TextDecoder("utf-8", { fatal: true }).decode(await response.arrayBuffer()).trim();
    // 静音可以得到 { text: "" }，空响应、网页和伪装成纯文本的错误对象不算结果。
    if (!raw || (type === "text/plain" && /^[{\[]/.test(raw) && isJson(raw))) throw invalid;
    const text = type === "application/json" ? JSON.parse(raw)?.text : raw;
    if (typeof text !== "string" || /[\x00-\x08\x0b\x0c\x0e-\x1f]/.test(text) ||
      /^\s*<(?:!doctype|html|head|body|\?xml)\b/i.test(text) || (apiKey && text.includes(apiKey))) throw invalid;
    return text.trim();
  } catch { throw invalid; }
}

function isJson(raw: string) {
  try { JSON.parse(raw); return true; } catch { return false; }
}

// 按要求返回 MP3。ID3 只是标签，至少要有连续的完整 Layer III 帧，不能只看响应头或文件开头。
function mp3(bytes: Buffer): boolean {
  let at = 0;
  if (bytes.toString("ascii", 0, 3) === "ID3") {
    if (bytes.length < 10 || bytes.subarray(6, 10).some(value => value > 127)) return false;
    at = 10 + bytes.subarray(6, 10).reduce((size, value) => size * 128 + value, 0);
    if (bytes[3] === 4 && (bytes[5] & 16)) at += 10;
  }
  let frames = 0, rate = 0;
  while (at + 4 <= bytes.length) {
    if (bytes.length - at === 128 && bytes.toString("ascii", at, at + 3) === "TAG") return frames >= 2;
    const flags = bytes[at + 1], version = (flags >> 3) & 3, spec = bytes[at + 2];
    if (bytes[at] !== 255 || (flags & 0xe6) !== 0xe2 || version === 1) return false;
    const kbps = (version === 3 ? [0, 32, 40, 48, 56, 64, 80, 96, 112, 128, 160, 192, 224, 256, 320]
      : [0, 8, 16, 24, 32, 40, 48, 56, 64, 80, 96, 112, 128, 144, 160])[spec >> 4];
    const hz = [44100, 48000, 32000][(spec >> 2) & 3] / (version === 3 ? 1 : version === 2 ? 2 : 4);
    if (!kbps || !hz || (rate && hz !== rate)) return false;
    rate = hz;
    at += Math.floor((version === 3 ? 144000 : 72000) * kbps / hz) + ((spec >> 1) & 1);
    if (at > bytes.length) return false;
    frames++;
  }
  return frames >= 2 && at === bytes.length;
}

export async function speechAudio(response: Response, apiKey: string) {
  const type = mediaType(response) || "audio/mpeg";
  const bytes = Buffer.from(await response.arrayBuffer());
  if (!["audio/mpeg", "audio/mp3", "application/octet-stream"].includes(type) ||
      (apiKey && bytes.includes(apiKey)) || !mp3(bytes)) throw new Refused("朗读服务没有返回完整的 MP3 音频。");
  return { bytes, type };
}
