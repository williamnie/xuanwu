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
import { t, zh, localize } from "../../../backend-ts/src/core/web/i18n.ts";
import { cardsOn, canReportCard } from "../../../backend-ts/src/core/web/homeRows.ts";
import { timeline } from "./history.ts";
import { chatModel } from "./chatModel.ts";
import { chatKeys } from "./chatInput.ts";
import { chatMenu } from "./chatMenu.ts";
import { uploads } from "../../../backend-ts/src/core/web/uploads.ts";
import { sendKey } from "../../../backend-ts/src/core/web/sendKey.ts";
import { replyDrafts } from "./replyDrafts.ts";
import { bindButton, ui } from "./ui.ts";
import { answerSubject } from "../../../backend-ts/src/core/web/answerSubject.ts";
import { snoozeButton } from "../../../backend-ts/src/core/web/snooze.ts";
import { approve, ask, post, report } from "./client.ts";
import { action, mini, spacer, type Go } from "./views.ts";

export function messages(go: Go, search: () => void) {
  const retryHeldKey = sendKey(), discardHeldKey = sendKey();
  async function sayHeldCommand(key: ReturnType<typeof sendKey>, commandKey: "retryHeldCommand" | "discardHeldCommand") {
    const text = t(commandKey);
    if (await ask("say", { text, files: [], key: key.of(text) })) {
      key.sent();
      if (!location.hash || location.hash.startsWith("#chat")) go("chat");
      chat.bottom();
    }
  }
  const chat = timeline(go, () => sayHeldCommand(retryHeldKey, "retryHeldCommand"), () => sayHeldCommand(discardHeldKey, "discardHeldCommand")),
    input = tag("textarea", "", { rows: "1", placeholder: "发消息给玄武…", "aria-label": "发消息给玄武" });
  const drafts = replyDrafts(() => uploads({ report, changed: update }));
  let draft = drafts.open("");
  const reference = tag("span", "cut");
  const failure = tag("div", "lab-problem", { role: "alert", hidden: "" });
  const clear = mini("返回普通对话", "x", () => reply());
  const replying = tag("div", "line reply-reference", { hidden: "" }, reference, spacer(), clear);
  const send = mini("发送", "arrow-up", submit),
    attach = mini("添加附件", "paperclip", () => draft.files.picker.click());
  const model = chatModel(update);
  const menu = chatMenu(input, () => draft.files, model, go, search);
  function shortcut(symbol: "$" | "/", title: string) {
    const b = action(title, () => menu.open(symbol), "", "mini chat-shortcut");
    b.textContent = symbol;
    return b;
  }
  const mention = mini("引用 Agent、项目或文件", "at-sign", () => menu.open("@"));
  const skills = shortcut("$", "选择技能");
  const commands = shortcut("/", "快捷命令");
  bindButton(attach, () => ui("添加附件", "Attach file"));
  bindButton(mention, () => ui("引用 Agent、项目或文件", "Mention an agent, project or file"));
  bindButton(clear, () => ui("返回普通对话", "Return to chat"));
  const composer = tag(
    "form",
    "ds-composer lab-composer",
    {},
    menu.root,
    replying,
    failure,
    draft.files.picks,
    input,
    tag(
      "div",
      "ds-composer-foot",
      {},
      attach,
      draft.files.picker,
      mention, skills, commands,
      spacer(),
      model.wrap,
      send,
    ),
  );
  const bottom = tag("div", "lab-bottom", {}, composer);
  let pending = false;
  function labels() {
    const ref = draft.ref;
    replying.hidden = !ref;
    reference.textContent = reference.title = ui("关于 ", "Regarding ") + ref;
    input.placeholder = ref ? ui("输入回复…", "Write a reply…") : ui("发消息给玄武…", "Message Xuanwu…");
    input.ariaLabel = ui("发消息给玄武", "Message Xuanwu");
    skills.title = skills.ariaLabel = ui("选择技能", "Choose skill");
    commands.title = commands.ariaLabel = ui("快捷命令", "Commands");
    send.title = ui("发送（Enter） · Shift + Enter 换行", "Enter to send · Shift + Enter for a new line");
    send.ariaLabel = ui("发送", "Send");
  }
  function switchDraft(ref: string) {
    if (ref === draft.ref) return;
    menu.close();
    draft.text = input.value;
    if (!pending && !draft.text && !draft.files.drafts.length) drafts.clear(draft.ref);
    const next = drafts.open(ref);
    draft.files.picks.replaceWith(next.files.picks);
    draft.files.picker.replaceWith(next.files.picker);
    draft = next;
    input.value = draft.text;
    input.onpaste = draft.files.paste;
    labels();
    draft.files.localize();
  }
  function reply(ref = "") {
    switchDraft(ref);
    go("chat");
    input.focus();
  }
  function update() {
    failure.hidden = !draft.error;
    failure.textContent = draft.error;
    send.disabled = pending || model.switching || (!input.value.trim() && !draft.files.drafts.length);
    input.style.height = "auto";
    input.style.height = Math.min(160, input.scrollHeight) + "px";
  }
  async function submit() {
    const current = draft;
    const { ref, files } = current;
    const text = input.value.trim(), mine = files.drafts;
    if (pending || model.switching || (!text && !mine.length)) return;
    if (mine.some((f) => !f.id)) return report(mine.some((f) => f.problem) ? t("removeFailed") : t("waitUploads"));
    const body = current.request(text, mine.map(f => f.id!));
    current.error = "";
    pending = true;
    update();
    try {
      if (await ask("say", body, message => { current.error = message; })) {
        current.sent();
        files.drop(...mine);
        if (current !== draft) {
          if (current.text.trim() === text) current.text = "";
          if (!current.text && !current.files.drafts.length) drafts.clear(ref);
          return;
        }
        if (input.value.trim() === text) input.value = "";
        if (!input.value && !files.drafts.length && ref) {
          switchDraft("");
          drafts.clear(ref);
        }
        if (!location.hash || location.hash.startsWith("#chat")) go("chat");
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
  input.addEventListener("input", () => { draft.error = ""; update(); });
  input.onpaste = draft.files.paste;
  const keys = chatKeys(menu.key, submit);
  input.addEventListener("compositionstart", keys.start);
  input.addEventListener("compositionend", keys.end);
  input.onkeyup = keys.up;
  input.onkeydown = keys.down;
  composer.ondragover = (e) => e.preventDefault();
  composer.ondrop = (e) => {
    if (e.dataTransfer?.files.length) {
      e.preventDefault();
      draft.files.add(e.dataTransfer.files);
    }
  };
  localize(() => {
    labels();
    draft.files.localize();
  });
  update();
  return {
    chat,
    input,
    bottom,
    show(s: State) {
      menu.show(s);
      model.show(s);
      update();
    },
    reply,
    get reference() { return draft.ref; },
    clearReference: () => switchDraft(""),
  };
}

export const desk = tag("div", "lab-desk");
let skew = 0,
  visible = new Set<string>(),
  extraContainer: HTMLElement | undefined;
const sent = new Set<string>();
export function watchDrawer(node: HTMLElement) {
  extraContainer = node;
}
export function requests(page: string, s: State, go: Go) {
  const raw = cardsOn(page, s);
  // 主对话底部只保留倒计时和按住的紧急卡；待办页的普通决策卡留在这里，未知回执与后台排期各有分区。
  const all = page === "chat"
    ? { asks: [], grants: [], waiting: raw.waiting.filter((r) => r.kind === "countdown" || r.kind === "held"), spoken: [] }
    : page === "home"
      ? { asks: raw.asks, grants: raw.grants, waiting: raw.waiting.filter((r) => r.kind === "card" || r.kind === "countdown" || r.kind === "held"), spoken: [] }
      : raw;
  skew = s.skew;
  const ids = [...s.waiting.filter((r) => r.kind === "card" || r.kind === "countdown" || r.kind === "held"), ...s.grants.filter((r) => r.state === "card")]
    .filter((r) => !r.seen)
    .map((r) => r.ref);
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
  const containers = extraContainer && !extraContainer.hidden ? [desk, extraContainer] : [desk];
  for (const container of containers) {
    container.querySelectorAll<HTMLElement>("[data-ref]").forEach((node) => {
      const ref = node.dataset.ref!;
      if (visible.has(ref) && !sent.has(ref) && canReportCard(node)) {
        sent.add(ref);
        refs.push(ref);
      }
    });
  }
  if (refs.length)
    void post("shown", { refs }).then((ok) => {
      if (!ok) refs.forEach((r) => sent.delete(r));
    });
}, 250);

const detail = (text: string) => (text ? tag("div", "detail", {}, text) : null);

function deskCards(s: State, paired: boolean, go: Go, spoken: State["todos"] = []): Kid[] {
  function agree({ ref, approvalVersion }: { ref: string; approvalVersion?: string }) {
    if (s.real && !paired)
      return button(ui("配对本机", "Pair this Mac"), async () => go("pet"), { small: true, title: ui("配对后可在这里同意，也可用手机处理", "Pair this computer to approve here or use your phone.") });
    const yes = button(
      t("approve"),
      async () => {
        if (!s.real) return post("card", { ref, ok: true });
        if (!approvalVersion) return report(ui("请刷新待办。如果仍无法确认，请更新中枢或在已配对的设备上处理。", "Refresh the inbox. If still unavailable, update the hub or approve on a paired device."));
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
        item.cause && tag("details", "request-source", {}, tag("summary", "", {}, ui("查看来源", "View source")), detail(item.cause)),
      ];
      const actions = [
        agree(item),
        button(t("decline"), () => post("card", { ref: item.ref, ok: false }), { small: true }),
        s.subjectsVersion ? snoozeButton(item.ref) : null,
      ];
      return item.said
        ? spokenCard(item.ref, item.said, item.text, details, actions)
        : card(item.ref, "warn", ui("待确认", "Needs review"), item.text, details, actions);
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
