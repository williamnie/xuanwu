import { Refused } from "../turn.ts";

type Kind = "asr" | "tts";
export interface VoiceAccount {
  provider: "voice:asr" | "voice:tts";
  baseUrl: string;
  model: string;
  apiKey: string;
  voice: string;
}
type View = Omit<VoiceAccount, "apiKey" | "provider"> & { hasKey: boolean };
export interface VoiceView { asr?: View; tts?: View }
const MAX_AUDIO = 25 * 1024 * 1024;
const headers = { "cache-control": "no-store" };
const bad = (status: number, message: string) => Response.json({ message }, { status, headers });

export function voiceAccount(kind: Kind, body: Record<string, unknown>, old?: VoiceAccount): VoiceAccount {
  const raw = typeof body.baseUrl === "string" ? body.baseUrl.trim() : "";
  const url = URL.parse(raw);
  if (!url || !/^https?:\/\//i.test(raw) || raw.length > 2048 || url.username || url.password || /[?#\\\s\x00-\x1f]/.test(raw)) {
    throw new Refused("请填 http 或 https 开头的地址，不要带账号、密钥或查询参数。");
  }
  const baseUrl = url.href.replace(/\/+$/, "");
  const field = (value: unknown, label: string) => {
    if (typeof value !== "string" || !value.trim() || value.length > 256 || /[\x00-\x1f\x7f]/.test(value)) throw new Refused("请检查" + label + "。");
    return value.trim();
  };
  const model = field(body.model, "模型名");
  const voice = kind === "tts" ? field(body.voice || "alloy", "音色") : "";
  if (old?.apiKey && old.baseUrl !== baseUrl && !body.apiKey) throw new Refused("换地址请重新填密钥。新服务不用密钥的话，请先移除原来的服务。");
  const apiKey = body.apiKey ?? old?.apiKey ?? "";
  if (typeof apiKey !== "string" || apiKey.length > 4096 || /[^!-~]/.test(apiKey)) throw new Refused("请检查密钥里有没有空格或不支持的字符。");
  if (apiKey && [raw, baseUrl, model, voice].some(value => value.includes(apiKey))) throw new Refused("密钥只能填在密钥框里。");
  return { provider: `voice:${kind}`, baseUrl, model, voice, apiKey };
}

/** 一秒静音，单声道、16 kHz、16 位。试识别不用主人的录音。 */
function silence() {
  const wav = Buffer.alloc(44 + 32000);
  wav.write("RIFF");
  wav.writeUInt32LE(wav.length - 8, 4);
  wav.write("WAVEfmt ", 8);
  wav.writeUInt32LE(16, 16);
  wav.writeUInt16LE(1, 20);
  wav.writeUInt16LE(1, 22);
  wav.writeUInt32LE(16000, 24);
  wav.writeUInt32LE(32000, 28);
  wav.writeUInt16LE(2, 32);
  wav.writeUInt16LE(16, 34);
  wav.write("data", 36);
  wav.writeUInt32LE(32000, 40);
  return new File([wav], "test.wav", { type: "audio/wav" });
}

async function send(one: VoiceAccount, body: FormData | string, signal: AbortSignal) {
  const path = body instanceof FormData ? "/audio/transcriptions" : "/audio/speech";
  const url = one.baseUrl.endsWith(path) ? one.baseUrl : one.baseUrl + path;
  const headers = new Headers();
  if (one.apiKey) headers.set("authorization", "Bearer " + one.apiKey);
  if (typeof body === "string") headers.set("content-type", "application/json");
  const result = await fetch(url, { method: "POST", headers, body, signal, redirect: "error" });
  if (!result.ok) {
    void result.body?.cancel();
    throw new Refused(result.status === 401 || result.status === 403 ? "语音服务拒绝了请求，请检查密钥和权限。" : "语音服务没能处理请求，请检查地址和模型。");
  }
  return result;
}

async function transcribe(one: VoiceAccount, file: File, language: unknown, signal: AbortSignal) {
  const form = new FormData();
  form.append("file", file, file.name || "voice.m4a");
  form.append("model", one.model);
  if (typeof language === "string" && language.trim()) form.append("language", language.trim());
  const result = await send(one, form, signal);
  const type = result.headers.get("content-type")?.toLowerCase() ?? "";
  const text = type.includes("application/json") ? (await result.json() as { text?: unknown })?.text : await result.text();
  if (typeof text !== "string" || type.includes("text/html") || (one.apiKey && text.includes(one.apiKey))) throw new Refused("识别服务没有返回正常的文字。");
  return Response.json({ text: text.trim() }, { headers });
}

async function speak(one: VoiceAccount, text: string, body: Record<string, unknown>, signal: AbortSignal) {
  const voice = typeof body.voice === "string" && body.voice.trim() || one.voice;
  const speed = typeof body.speed === "number" && Number.isFinite(body.speed) ? Math.min(2, Math.max(0.5, body.speed)) : 1;
  const result = await send(one, JSON.stringify({ model: one.model, input: text.slice(0, 4000), voice, speed, response_format: "mp3" }), signal);
  const bytes = Buffer.from(await result.arrayBuffer());
  const type = result.headers.get("content-type")?.split(";")[0].trim() || "audio/mpeg";
  if (!bytes.length || !/^(audio\/|application\/octet-stream)/i.test(type) || (one.apiKey && (type.includes(one.apiKey) || bytes.includes(one.apiKey)))) throw new Refused("朗读服务没有返回正常的音频。");
  return new Response(bytes, { headers: { ...headers, "content-type": type } });
}

export function openVoice(keys: {
  get(kind: Kind): VoiceAccount | undefined;
  keep(kind: Kind, one?: VoiceAccount): void;
}, timeout = 45_000) {
  const until = (signal: AbortSignal) => AbortSignal.any([signal, AbortSignal.timeout(timeout)]);
  const view = (one?: VoiceAccount) => one && ({ baseUrl: one.baseUrl, model: one.model, voice: one.voice, hasKey: !!one.apiKey });
  const problem = (error: unknown, signal: AbortSignal) => signal.aborted ? "语音服务等了太久或连接已断开。"
    : error instanceof Refused ? error.message : "连不上语音服务，请检查地址和模型。";
  let saving = false;
  return {
    view: (): VoiceView => ({ asr: view(keys.get("asr")), tts: view(keys.get("tts")) }),
    async save(body: Record<string, unknown>, signal: AbortSignal) {
      const { kind, act } = body;
      if (kind !== "asr" && kind !== "tts") throw new Refused("请选择语音识别或朗读。");
      if (saving) throw new Refused("正在试语音，等一下再改。");
      if (act === "remove") return keys.keep(kind);
      if (act !== "save") throw new Refused("请选择要做的操作。");
      const one = voiceAccount(kind, body, keys.get(kind));
      const stop = until(signal);
      saving = true;
      try {
        if (kind === "asr") await transcribe(one, silence(), "", stop);
        else await speak(one, "你好，我是玄武。", {}, stop);
        stop.throwIfAborted();
        keys.keep(kind, one);
      } catch (error) { throw new Refused(problem(error, stop)); }
      finally { saving = false; }
    },
    status() {
      const asr = keys.get("asr"), tts = keys.get("tts");
      // 现有 App 只在 404 时收起入口，两个开关都是 false 也会显示按钮。
      if (!asr && !tts) return bad(404, "还没设置手机语音");
      return Response.json({ asr_enabled: !!asr, tts_enabled: !!tts, asr_model: asr?.model ?? "",
        tts_model: tts?.model ?? "", tts_voice: tts?.voice ?? "", auto_speak: true }, { headers });
    },
    async transcribe(request: Request, paired: () => boolean) {
      const one = keys.get("asr");
      if (!one) return bad(503, "请先在电脑的设置里接上语音识别");
      if (Number(request.headers.get("content-length")) > MAX_AUDIO + 64 * 1024) return bad(400, "录音太大了，最多 25 MB");
      const form = await request.formData().catch(() => null);
      const file = form?.get("file");
      if (!(file instanceof File) || !file.size) return bad(400, "没有收到录音");
      if (file.size > MAX_AUDIO) return bad(400, "录音太大了，最多 25 MB");
      if (!paired()) return bad(401, "这台设备已经撤掉了");
      if (keys.get("asr") !== one) return bad(409, "语音设置变了，请重新录音");
      const stop = until(request.signal);
      try { return await transcribe(one, file, form?.get("language"), stop); }
      catch (error) { return bad(502, problem(error, stop)); }
    },
    async speak(body: Record<string, unknown>, signal: AbortSignal) {
      const one = keys.get("tts");
      if (!one) return bad(503, "请先在电脑的设置里接上朗读");
      const text = typeof body.text === "string" ? body.text.trim() : "";
      if (!text) return bad(400, "朗读内容不能为空");
      const stop = until(signal);
      try { return await speak(one, text, body, stop); }
      catch (error) { return bad(502, problem(error, stop)); }
    },
  };
}
