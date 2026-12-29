import { chatArrivals, type Snapshot } from "./chatUnread.ts";
import { button, note, row, section, tag } from "./dom.ts";
import { currentLanguage, t } from "./i18n.ts";

type Options = { sound: boolean; notify: boolean };
const key = "xuanwu:chat-alerts";
const desktop = () => location.protocol === "mygo:";
function preferences(): Options {
  try {
    const value = JSON.parse(localStorage.getItem(key) ?? "{}");
    return { sound: value.sound !== false, notify: value.notify === true };
  } catch { return { sound: true, notify: false }; }
}
let options = preferences();
function save(change: Partial<Options>) {
  options = { ...options, ...change };
  try { localStorage.setItem(key, JSON.stringify(options)); } catch { /* 本窗口仍然生效 */ }
}

let audio: AudioContext | undefined;
function unlock() {
  try {
    if (!audio || audio.state === "closed") audio = new AudioContext();
    if (audio.state !== "running") void audio.resume().catch(() => {});
  } catch { /* 浏览器可能禁用声音 */ }
}
function ring() {
  if (!audio || audio.state !== "running") return false;
  try {
    const tone = audio.createOscillator(), volume = audio.createGain(), now = audio.currentTime;
    tone.frequency.value = 880;
    volume.gain.setValueAtTime(0, now);
    volume.gain.linearRampToValueAtTime(0.1, now + 0.012);
    volume.gain.exponentialRampToValueAtTime(0.0001, now + 0.32);
    tone.connect(volume).connect(audio.destination);
    tone.start(now);
    tone.stop(now + 0.33);
    return true;
  } catch { return false; }
}

export async function sendAlert(prefs: Options, reading: boolean, play: () => void, notify: (sound: boolean) => Promise<void>) {
  if (prefs.notify && !reading) {
    try { await notify(prefs.sound); return; } catch { /* 通知不可用时仍然可以单独响一声 */ }
  }
  if (prefs.sound) play();
}

async function notify(sound: boolean, openChat?: () => void) {
  const test = !openChat;
  if (desktop()) {
    const response = await fetch("/desktop/notice", {
      method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ sound, test, language: currentLanguage() }),
    });
    if (!response.ok) throw Error();
    return;
  }
  if (test && Notification.permission === "default") await Notification.requestPermission();
  if (Notification.permission !== "granted") throw Error();
  const localSound = sound && audio?.state === "running";
  const notice = new Notification(t("brand"), {
    tag: "xuanwu-chat", body: t(test ? "alertTest" : "alertBody"), silent: !sound || localSound,
  });
  if (localSound) ring();
  if (openChat) notice.onclick = () => { notice.close(); window.focus(); openChat(); };
}

export function alertSettings() {
  const sound = tag("input", "", { type: "checkbox", "aria-label": t("messageSound") });
  const system = tag("input", "", { type: "checkbox", "aria-label": t("systemAlerts") });
  const supported = desktop() || typeof Notification !== "undefined";
  const denied = supported && !desktop() && Notification.permission === "denied";
  const hint = note(t(!supported ? "alertUnsupported" : denied ? "alertDenied" : "chatAlertHint"));
  const error = note("");
  error.hidden = true;
  sound.checked = options.sound;
  sound.onchange = () => {
    save({ sound: sound.checked });
    if (sound.checked) unlock();
  };
  system.disabled = !supported;
  system.checked = options.notify && supported && !denied;
  system.onchange = async () => {
    system.disabled = true;
    try {
      if (system.checked) await notify(false);
      save({ notify: system.checked });
      hint.textContent = t("chatAlertHint");
    } catch {
      system.checked = false;
      save({ notify: false });
      hint.textContent = t("alertDenied");
    } finally { system.disabled = false; }
  };
  const preview = button(t("previewSound"), async () => {
    unlock();
    if (audio?.state === "suspended") await Promise.race([audio.resume().catch(() => {}), new Promise(resolve => setTimeout(resolve, 500))]);
    error.hidden = ring();
    error.textContent = t("soundFailed");
  }, { small: true });
  return section(t("messageAlerts"), [
    row(t("messageSound"), [error], [preview, sound]),
    row(t("systemAlerts"), [hint], [system]),
  ], "");
}

export function chatAlerts(open: () => void) {
  const arrived = chatArrivals();
  const gesture = () => { if (options.sound && audio?.state !== "running") unlock(); };
  window.addEventListener("click", gesture);
  window.addEventListener("keydown", gesture);
  window.addEventListener("storage", event => { if (event.key === key) options = preferences(); });
  if (desktop()) {
    window.addEventListener("xuanwu-open-chat", open);
    gesture();
  }

  let current: Snapshot | undefined, pending = false;
  function receive(s: Snapshot, reading: () => boolean) {
    const run = () => {
      if (arrived(s)) void sendAlert(options, reading(), ring, sound => notify(sound, open));
    };
    // 多个标签页同时收到快照时，让它们依次核对上次提醒的位置。
    if (!desktop() && navigator.locks) void navigator.locks.request(key, run).catch(run);
    else run();
  }
  // 隐藏后原有事件流会关闭。只问最新编号，不刷新页面，也不替主人把卡片报成已读。
  async function poll() {
    if (!current || pending || !document.hidden || !(options.notify || (options.sound && audio))) return;
    pending = true;
    try {
      const response = await fetch("/api/talk?latest=1", { signal: AbortSignal.timeout(8000) });
      if (!response.ok) return;
      const data = await response.json();
      if (document.hidden && data.instanceId === current.instanceId && Array.isArray(data.chatMarks))
        receive({ instanceId: data.instanceId, chatMarks: data.chatMarks, talk: [] }, () => false);
    } catch { /* 临时断开，下次再查 */ }
    finally { pending = false; }
  }
  window.setInterval(poll, 5000);
  return (s: Snapshot, reading: () => boolean) => {
    if (current === s) return;
    current = s;
    receive(s, reading);
  };
}
