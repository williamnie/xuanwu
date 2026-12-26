/// <reference lib="dom" />
import { t } from "./i18n.ts";
import type { VoiceView } from "../app/voice.ts";
import type { LoginRequest } from "./chatgptPanel.ts";
import { note, tag } from "./dom.ts";

/** 两项各自试通才保存。密钥只留在密码框里，提交或离开设置时清掉。 */
export function voicePanel(kind: keyof VoiceView, request: LoginRequest) {
  const listen = kind === "asr", title = listen ? t("asr") : t("tts");
  const address = tag("input", "ds-input", { type: "url", required: "", placeholder: "https://api.openai.com/v1" });
  const model = tag("input", "ds-input", { required: "", spellcheck: "false" });
  const voice = tag("input", "ds-input", { placeholder: "alloy", spellcheck: "false" });
  const key = tag("input", "ds-input", { type: "password", autocomplete: "new-password" });
  const field = (label: string, input: HTMLInputElement) => tag("label", "lab-field", {}, tag("span", "ds-mono-label", {}, label), input);
  const save = tag("button", "ds-btn", { type: "submit" }, t("testVoice"));
  const remove = tag("button", "ds-btn ds-btn--danger", { type: "button" }, t("removeService"));
  const message = tag("div", "lab-note", { role: "status" });
  const status = note("");
  const root = tag("form", "lab-section", { "aria-label": title, autocomplete: "off" },
    tag("h2", "", {}, title), status,
    field(t("serviceUrl"), address), field(t("models"), model), !listen && field(t("voice"), voice), field(t("key"), key),
    note(listen ? t("asrHint") : t("ttsHint")),
    note(t("voiceBilling")),
    tag("div", "lab-actions", {}, save, remove), message);
  let current: VoiceView[typeof kind], ready = false, busy = false;
  function reset() {
    address.value = current?.baseUrl ?? "";
    model.value = current?.model ?? (listen ? "whisper-1" : "tts-1");
    voice.value = current?.voice ?? "alloy";
    key.value = "";
    key.placeholder = current?.hasKey ? t("keyOnChange") : t("optionalHint");
    status.textContent = (current ? t("configured") : t("notConfigured")) + t("openaiHint");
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
    message.replaceChildren(tag("span", "ds-spinner"), act === "save" ? t("testing") : t("removing"));
    const answer = await request(body, error => message.replaceChildren(tag("span", "lab-problem", {}, error)));
    if (answer) message.textContent = act === "save" ? t("voiceSaved") : t("voiceRemoved");
    for (const box of fields) box.disabled = false;
    busy = false;
  }
  root.onsubmit = event => { event.preventDefault(); void change("save"); };
  remove.onclick = () => void change("remove");
  root.oninput = () => message.replaceChildren();
  return { root, show, clear() { reset(); message.replaceChildren(); } };
}
