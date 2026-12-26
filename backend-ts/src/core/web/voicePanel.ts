/// <reference lib="dom" />
import type { VoiceView } from "../app/voice.ts";
import type { LoginRequest } from "./chatgptPanel.ts";
import { note, tag } from "./dom.ts";

/** 两项各自试通才保存。密钥只留在密码框里，提交或离开设置时清掉。 */
export function voicePanel(kind: keyof VoiceView, request: LoginRequest) {
  const listen = kind === "asr", title = listen ? "语音识别" : "朗读回复";
  const address = tag("input", "ds-input", { type: "url", required: "", placeholder: "https://api.openai.com/v1" });
  const model = tag("input", "ds-input", { required: "", spellcheck: "false" });
  const voice = tag("input", "ds-input", { placeholder: "alloy", spellcheck: "false" });
  const key = tag("input", "ds-input", { type: "password", autocomplete: "new-password" });
  const field = (label: string, input: HTMLInputElement) => tag("label", "lab-field", {}, tag("span", "ds-mono-label", {}, label), input);
  const save = tag("button", "ds-btn", { type: "submit" }, "试用并保存");
  const remove = tag("button", "ds-btn ds-btn--danger", { type: "button" }, "移除服务");
  const message = tag("div", "lab-note", { role: "status" });
  const status = note("");
  const root = tag("form", "lab-section", { "aria-label": title, autocomplete: "off" },
    tag("h2", "", {}, title), status,
    field("服务地址", address), field("模型", model), !listen && field("音色", voice), field("密钥", key),
    note(listen ? "用一秒静音试识别。手机录音转成文字后，玄武不留录音。" : "用“你好，我是玄武。”试朗读。"),
    note("试用可能收费。密钥只存在这台电脑上。"),
    tag("div", "lab-actions", {}, save, remove), message);
  let current: VoiceView[typeof kind], ready = false, busy = false;
  function reset() {
    address.value = current?.baseUrl ?? "";
    model.value = current?.model ?? (listen ? "whisper-1" : "tts-1");
    voice.value = current?.voice ?? "alloy";
    key.value = "";
    key.placeholder = current?.hasKey ? "留空沿用原密钥，换地址请重填" : "服务不需要密钥时留空";
    status.textContent = (current ? "已接上。" : "还没接上。") + "请用兼容 OpenAI 的接口。";
    remove.hidden = !current;
  }
  function show(next: VoiceView) {
    if (ready && JSON.stringify(current) === JSON.stringify(next[kind])) return;
    ready = true;
    current = next[kind];
    reset();
  }
  async function change(act: "save" | "remove") {
    if (busy) return;
    const fields = [address, model, voice, key, save, remove];
    const body = act === "remove" ? { act, kind } : { act, kind, baseUrl: address.value.trim(), model: model.value.trim(),
      voice: listen ? undefined : voice.value.trim(), apiKey: key.value.trim() || undefined };
    key.value = "";
    busy = true;
    for (const box of fields) box.disabled = true;
    message.replaceChildren(tag("span", "ds-spinner"), act === "save" ? " 正在试用…" : " 正在移除…");
    const answer = await request(body, error => message.replaceChildren(tag("span", "lab-problem", {}, error)));
    if (answer) message.textContent = act === "save" ? "试通了，已保存。重新打开手机 App 就能用。" : "已移除服务和密钥。";
    for (const box of fields) box.disabled = false;
    busy = false;
  }
  root.onsubmit = event => { event.preventDefault(); void change("save"); };
  remove.onclick = () => void change("remove");
  root.oninput = () => message.replaceChildren();
  return { root, show, clear() { reset(); message.replaceChildren(); } };
}
