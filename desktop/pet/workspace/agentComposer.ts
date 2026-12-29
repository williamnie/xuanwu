import type {
  AppAgentSession as Session,
  AppAgentSessionSummary as Summary,
} from "../../../backend-ts/src/app/appSessionContract.ts";
import { icon, note, tag } from "../../../backend-ts/src/core/web/dom.ts";
import { t } from "../../../backend-ts/src/core/web/i18n.ts";
import { sessionReply } from "../../../backend-ts/src/core/web/sessions.ts";
import { action, mini, spacer } from "./views.ts";
import { uploads } from "../../../backend-ts/src/core/web/uploads.ts";
import type { ReplySettings } from "../../../backend-ts/src/app/sessionReplySettings.ts";
import { agentSettings } from "./agentSettings.ts";
import { sourceOf } from "./agentList.ts";
import { popup } from "./agentSidebar.ts";
import { submitOnEnter } from "./agentConversation.ts";

export function agentComposer(reload: () => Promise<void>, bottom: () => void) {
  type Reply = ReturnType<typeof create>;
  // 草稿和它开始时的会话版本一起保留，不把旧草稿绑到新一轮。
  const drafts = new Map<string, Reply>();
  let key = "",
    reply: Reply | undefined,
    session: Session | undefined;
  const root = tag("div", "agent-foot");
  const error = note("");
  error.setAttribute("role", "alert");
  const counter = tag("span", "agent-counter");
  const origin = tag("span", "line cut");
  const branch = tag("span", "line cut");
  const context = tag("div", "line agent-context", {}, origin, spacer(), branch);
  const card = tag("div", "agent-compose");
  const controls = agentSettings((next) => {
    if (!reply || reply.input.disabled) return;
    reply.settings = next;
    sync();
    reply.input.focus();
  });
  function sync() {
    if (!reply || !session) return;
    const { settings, files, input } = reply;
    const problem = controls.show(session, settings);
    const attachments = files.drafts;
    const ids = attachments.flatMap((f) => (f.id ? [f.id] : []));
    reply.configure(
      {
        ...(Object.values(settings).some(Boolean) ? { settings } : {}),
        ...(ids.length ? { files: ids } : {}),
      },
      problem || attachments.length !== ids.length,
    );
    add.disabled = input.disabled;
    controls.wrap.inert = input.disabled;
  }
  const attach = action(
    "添加附件",
    () => {
      extras.close();
      if (reply && !reply.input.disabled) reply.files.picker.click();
    },
    "paperclip",
  );
  card.ondragover = (e) => e.preventDefault();
  card.ondrop = (e) => {
    e.preventDefault();
    if (e.dataTransfer?.files.length && reply && !reply.input.disabled) reply.files.add(e.dataTransfer.files);
  };
  const quoteLast = action(
    "引用上一条回复",
    () => quote(session?.turns.findLast((t) => t.assistant)?.assistant ?? ""),
    "quote",
  );
  const code = action(
    "插入代码块",
    () => {
      if (!reply) return;
      const input = reply.input;
      const selected = input.value.slice(input.selectionStart, input.selectionEnd);
      insert("```\n" + selected + "\n```\n", 5);
    },
    "code-xml",
  );
  const add = mini("添加附件或插入内容", "plus", () => {});
  const extras = popup(add, tag("div", "agent-menu", {}, attach, quoteLast, code));
  const expand = mini("展开输入框", "maximize-2", () => {
    setExpanded(!card.classList.contains("expanded"));
    reply?.input.focus();
  });
  function setExpanded(on: boolean) {
    card.classList.toggle("expanded", on);
    expand.title = on ? "收起输入框" : "展开输入框";
    expand.setAttribute("aria-label", expand.title);
    expand.setAttribute("aria-expanded", String(on));
    expand.replaceChildren(icon(on ? "minimize-2" : "maximize-2", 14));
    resize();
  }
  function resize() {
    if (!reply?.input.isConnected) return;
    const { input } = reply;
    input.style.height = "auto";
    input.style.height = input.scrollHeight + "px";
    const left = input.maxLength - input.value.length;
    counter.textContent = left <= 400 ? input.value.length + " / " + input.maxLength : "";
  }
  new ResizeObserver(([entry]) => {
    if (entry.contentRect.width && reply?.input.clientWidth !== lastWidth) {
      lastWidth = reply?.input.clientWidth;
      resize();
    }
  }).observe(card);
  let lastWidth: number | undefined;
  function insert(text: string, back = 0) {
    extras.close();
    if (!reply || reply.input.disabled || !text) return;
    const { input } = reply;
    input.focus();
    if (input.value.length + text.length - (input.selectionEnd - input.selectionStart) > input.maxLength) {
      error.textContent = "加入后超过 4000 字，请缩短内容。";
      return;
    }
    input.setRangeText(text, input.selectionStart, input.selectionEnd, "end");
    if (back) input.selectionStart = input.selectionEnd = input.selectionEnd - back;
    input.dispatchEvent(new Event("input", { bubbles: true }));
  }
  function quote(text: string) {
    if (!text) return;
    const prefix = reply?.input.selectionStart ? "\n" : "";
    insert(
      prefix +
        text
          .split("\n")
          .map((line) => "> " + line)
          .join("\n") +
        "\n\n",
    );
  }
  function create(subject: string) {
    const progress = note("");
    progress.setAttribute("role", "status");
    const files = uploads({
      report: (text) => {
        r.status.textContent = text;
      },
      changed: (pending, problem) => {
        progress.textContent = problem || (pending ? "正在上传附件…" : "");
        progress.classList.toggle("uploading", !problem && pending);
        if (reply?.files === files) sync();
      },
    });
    const r = sessionReply(
      subject,
      async () => {
        draft.settings = {};
        files.drop(...files.drafts);
        drafts.delete(subject);
        if (key !== subject) return;
        setExpanded(false);
        bottom();
        await reload();
      },
      (sending) => {
        files.picks.inert = sending;
        files.picker.disabled = sending;
        if (reply?.files === files) {
          add.disabled = sending || !session?.open || !session.version;
          controls.wrap.inert = add.disabled;
        }
      },
    );
    const draft = { ...r, files, progress, settings: {} as ReplySettings };
    r.result.classList.add("agent-notice");
    r.result.setAttribute("role", "status");
    const { input, send } = r;
    input.onpaste = files.paste;
    input.rows = 1;
    input.placeholder = "提出后续修改…";
    input.setAttribute("aria-label", "继续对话");
    input.addEventListener("input", () => {
      error.textContent = "";
      resize();
    });
    input.onkeydown = (e) => {
      if (e.key === "Escape" && card.classList.contains("expanded")) {
        e.stopPropagation();
        setExpanded(false);
      }
      if (!submitOnEnter(e)) return;
      e.preventDefault();
      if (!send.disabled) send.click();
    };
    send.title = "发送（Enter） · Shift + Enter 换行";
    send.setAttribute("aria-label", "发送");
    send.replaceChildren(icon("arrow-up", 16));
    return draft;
  }

  function location(s: Session, summary?: Summary) {
    const source = summary && sourceOf(summary);
    const place = source === "local" ? "本机" : source === "remote" ? "远程" : "";
    const label = [place, s.machine].filter(Boolean).join(" · ");
    const glyph = source === "remote" ? "cloud" : source === "local" ? "monitor" : "square-terminal";
    origin.title = label;
    origin.replaceChildren(icon(glyph, 14), tag("span", "cut", {}, label));
    branch.hidden = !s.branch;
    branch.title = s.branch;
    branch.replaceChildren(icon("git-branch", 14), tag("span", "cut", {}, s.branch));
  }

  function show(s?: Session, missed = false) {
    session = s;
    const next = s?.subject_key ?? "";
    if (next !== key) {
      if (reply && (reply.input.value || reply.files.drafts.length || Object.values(reply.settings).some(Boolean))) {
        reply.show(undefined);
        drafts.set(key, reply);
      }
      extras.close();
      controls.close();
      key = next;
      reply = key ? (drafts.get(key) ?? create(key)) : undefined;
      drafts.delete(key);
      error.textContent = "";
      setExpanded(false);
      if (reply) {
        const toolbar = tag(
          "div",
          "line agent-compose-tools",
          {},
          extras.wrap,
          controls.wrap,
          spacer(),
          expand,
          reply.send,
        );
        card.replaceChildren(
          reply.files.picker,
          reply.files.picks,
          reply.input,
          counter,
          controls.hint,
          reply.progress,
          error,
          reply.status,
          toolbar,
        );
        root.replaceChildren(reply.result, card, context);
      }
    }
    if (!s) {
      root.replaceChildren();
      return;
    }
    if (!reply) {
      root.replaceChildren(note(s.open ? "此会话只能查看，请在原电脑上继续。" : "会话已结束。"), context);
      return;
    }
    reply.show(missed ? undefined : s);
    sync();
    if (!s.open) reply.result.textContent = "会话已结束。";
    else if (missed) reply.result.textContent = "暂时连不上原电脑，恢复连接后再试。";
    // 运行状态已在正文显示，其他会话提示放在输入框上方。
    reply.result.hidden =
      s.messages?.at(-1)?.status === "running" && reply.result.textContent === t("sessionReplyQueued");
    quoteLast.disabled = !s.turns.some((t) => t.assistant);
    resize();
  }
  return { root, show, location };
}
