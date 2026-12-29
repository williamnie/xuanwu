import {
  tag,
  button,
  clockText,
  dayText,
  paint,
  requestCard as card,
  spokenCard,
  type State,
  type Kid,
} from "../../../backend-ts/src/core/web/dom.ts";
import { t, zh } from "../../../backend-ts/src/core/web/i18n.ts";
import { cardsOn, canReportCard } from "../../../backend-ts/src/core/web/homeRows.ts";
import { timeline } from "./history.ts";
import { mentionMenu } from "../../../backend-ts/src/core/web/mention.ts";
import { uploads } from "../../../backend-ts/src/core/web/uploads.ts";
import { sendKey } from "../../../backend-ts/src/core/web/sendKey.ts";
import { answerSubject } from "../../../backend-ts/src/core/web/answerSubject.ts";
import { snoozeButton } from "../../../backend-ts/src/core/web/snooze.ts";
import { approve, post, report } from "./client.ts";
import { action, mini, spacer, type Go } from "./views.ts";

export function messages(go: Go) {
  const chat = timeline(go),
    input = tag("textarea", "", { rows: "1", placeholder: "发消息给玄武…", "aria-label": "发消息给玄武" });
  const menu = mentionMenu(input),
    key = sendKey();
  const send = mini("发送", "arrow-up", submit),
    attach = mini("添加附件", "paperclip", () => files.picker.click());
  const files = uploads({ report, changed: update });
  const composer = tag(
    "form",
    "ds-composer lab-composer",
    {},
    menu.root,
    files.picks,
    input,
    tag(
      "div",
      "ds-composer-foot",
      {},
      attach,
      files.picker,
      mini("选择 Agent 或项目", "at-sign", () => insert("@")),
      action("交给 Agent", () => insert("@")),
      spacer(),
      send,
    ),
  );
  const bottom = tag("div", "lab-bottom", {}, composer);
  let pending = false;
  function update() {
    send.disabled = pending || (!input.value.trim() && !files.drafts.length);
    input.style.height = "auto";
    input.style.height = Math.min(160, input.scrollHeight) + "px";
  }
  function insert(text: string) {
    if (text === "@" && input.selectionStart > 0 && !/\s/.test(input.value[input.selectionStart - 1])) text = " @";
    input.setRangeText(text, input.selectionStart, input.selectionEnd, "end");
    input.focus();
    input.dispatchEvent(new Event("input"));
  }
  async function submit() {
    const text = input.value.trim(),
      mine = files.drafts;
    if (pending || (!text && !mine.length)) return;
    if (mine.some((f) => !f.id)) return report(mine.some((f) => f.problem) ? t("removeFailed") : t("waitUploads"));
    const body = { text, files: mine.map((f) => f.id) };
    pending = true;
    update();
    try {
      if (await post("say", { ...body, key: key.of(JSON.stringify(body)) })) {
        key.sent();
        if (input.value.trim() === text) input.value = "";
        files.drop(...mine);
        if (location.hash.startsWith("#chat/")) go("chat");
        chat.bottom();
      }
    } finally {
      pending = false;
      update();
    }
  }
  composer.onsubmit = (e) => {
    e.preventDefault();
    void submit();
  };
  input.oninput = update;
  input.onpaste = files.paste;
  input.onkeydown = (e) => {
    if (!menu.key(e) && e.key === "Enter" && !e.shiftKey && !e.isComposing) {
      e.preventDefault();
      void submit();
    }
  };
  composer.ondragover = (e) => e.preventDefault();
  composer.ondrop = (e) => {
    if (e.dataTransfer?.files.length) {
      e.preventDefault();
      files.add(e.dataTransfer.files);
    }
  };
  update();
  return {
    chat,
    input,
    bottom,
    update,
    reply(ref = "") {
      go("chat");
      if (ref) insert("关于 " + ref + " ");
      input.focus();
    },
  };
}

export const desk = tag("div", "lab-desk");
let skew = 0,
  visible = new Set<string>();
const sent = new Set<string>();
export function requests(page: string, s: State, go: Go) {
  const all = cardsOn(page, s);
  skew = s.skew;
  const ids = [...all.waiting, ...all.grants].filter((r) => !r.seen).map((r) => r.ref);
  visible = new Set(ids);
  for (const ref of sent) if (!visible.has(ref)) sent.delete(ref);
  const paired = s.devices.some((d) => d.kind === "pet" && !d.waiting);
  paint(desk, [all, all.spoken && s.subjectQuestions, s.real, paired, !!s.subjectsVersion, s.spokeIn], () => deskCards({ ...s, ...all }, paired, go, all.spoken));
}
setInterval(() => {
  for (const el of desk.querySelectorAll<HTMLElement>("[data-due]")) {
    const left = Math.max(0, Math.ceil((Number(el.dataset.due) - Date.now() - skew) / 1000));
    el.textContent = left ? t("startsIn", left) : t("imminent");
  }
  // 桌宠和主窗口分开确认可见性，最小化或被遮挡的卡片不能启动倒计时。
  if (!document.hasFocus() || document.hidden || !visible.size) return;
  const refs: string[] = [];
  desk.querySelectorAll<HTMLElement>("[data-ref]").forEach((node) => {
    const ref = node.dataset.ref!;
    if (visible.has(ref) && !sent.has(ref) && canReportCard(node)) {
      sent.add(ref);
      refs.push(ref);
    }
  });
  if (refs.length)
    void post("shown", { refs }).then((ok) => {
      if (!ok) refs.forEach((r) => sent.delete(r));
    });
}, 250);

const detail = (text: string) => (text ? tag("div", "detail", {}, text) : null);

function deskCards(s: State, paired: boolean, go: Go, spoken: State["todos"] = []): Kid[] {
  function agree({ ref, approvalVersion }: { ref: string; approvalVersion?: string }) {
    if (s.real && !paired)
      return button("配对本机", async () => go("pet"), { small: true, title: "配对后可在这里同意，也可用手机处理" });
    const yes = button(
      t("approve"),
      async () => {
        if (!s.real) return post("card", { ref, ok: true });
        if (!approvalVersion) return report("请刷新待办。如果仍无法确认，请更新中枢或在已配对的设备上处理。");
        await approve(ref, approvalVersion);
      },
      { icon: "check", small: true },
    );
    yes.classList.add("ds-btn--primary");
    return yes;
  }
  const cards = s.waiting.map((item) => {
    const stop = (text = t("cancel")) =>
      button(text, () => post("cancel", { ref: item.ref }), { icon: "x", danger: true, small: true });
    const why = [detail(item.cause), detail(item.note)];
    if (item.kind === "countdown") {
      const left = tag(
        "strong",
        "lab-left",
        item.dueAt === null ? {} : { "data-due": String(item.dueAt) },
        s.spokeIn && s.spokeIn !== zh.web ? t("countdownOn", s.spokeIn) : t("readyToStart"),
      );
      return card(item.ref, "warn", t("countdown"), item.text, [left, ...why], [stop()]);
    }
    if (item.kind === "card") {
      const details = [
        detail(item.note),
        item.cause && tag("details", "request-source", {}, tag("summary", "", {}, "查看来源"), detail(item.cause)),
      ];
      const actions = [
        agree(item),
        button(t("decline"), () => post("card", { ref: item.ref, ok: false }), { small: true }),
        s.subjectsVersion ? snoozeButton(item.ref) : null,
      ];
      return item.said
        ? spokenCard(item.ref, item.said, item.text, details, actions)
        : card(item.ref, "warn", "待确认", item.text, details, actions);
    }
    if (item.kind === "held")
      return card(item.ref, "idle", t("held"), item.text, [detail(t("heldReason")), ...why], [stop()]);
    if (item.kind === "later")
      return card(
        item.ref,
        "idle",
        t("scheduled"),
        item.text,
        [detail(item.when || (item.dueAt ? t("autoAt", dayText(item.dueAt), clockText(item.dueAt)) : "")), ...why],
        [stop()],
      );
    if (item.kind === "started") return card(item.ref, "warn", t("working"), item.text, why, []);
    return card(item.ref, "error", t("unknownResult"), item.text, [detail(t("noReceipt")), ...why], []);
  });
  // 对话里问的那句摆在这里，按钮跟着话走。
  const questions = spoken.flatMap((todo) => {
    const question = s.subjectQuestions?.find((one) => one.subjectKey === "todo:" + todo.ref.slice(1) + ":question");
    return question ? [spokenCard(todo.ref, todo.next, "", [answerSubject(question, () => post("stop", { ref: todo.ref }))], [])] : [];
  });
  return [
    ...questions,
    ...s.asks.map((row) =>
      card(
        row.ref,
        "warn",
        t("webChange"),
        row.text,
        [],
        [agree(row), button(t("dismiss"), () => post("card", { ref: row.ref, ok: false }), { icon: "x", small: true })],
      ),
    ),
    ...cards,
    ...s.grants.map((row) =>
      card(
        row.ref,
        "warn",
        t("grantRequest"),
        row.text,
        [],
        [agree(row), button(t("reject"), () => post("card", { ref: row.ref, ok: false }), { icon: "x", small: true })],
      ),
    ),
  ];
}
