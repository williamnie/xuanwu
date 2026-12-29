import { ui } from "./ui.ts";
import { tag, button, note } from "../../../backend-ts/src/core/web/dom.ts";
import type { State } from "../../../backend-ts/src/core/web/state.ts";

export const startup = document.getElementById("startup")!;
export const problem = tag("div", "desk-problem", { role: "alert", hidden: "" });
export const report = (text: string) => {
  problem.textContent = text;
  problem.hidden = !text;
};
let locked = false;
let update = () => {};
function code(command: string, title: string, cancellable: boolean): Promise<string | undefined> {
  const box = tag("input", "ds-input", { required: "", maxlength: "20", autocomplete: "off", placeholder: ui("输入一次性验证码", "Enter a one-time code") });
  const dialog = tag("dialog", "desk-dialog");
  const form = tag(
    "form",
    "lab-gate",
    {},
    tag("h1", "", {}, title),
    note(ui("在中枢所在电脑的终端运行以下命令，把验证码填到这里。", "Run this command in Terminal on the hub computer, then enter the code here.")),
    tag("code", "lab-code", {}, command),
    box,
    tag(
      "div",
      "lab-actions",
      {},
      tag("button", "ds-btn ds-btn--primary", { type: "submit" }, ui("确认", "Confirm")),
      cancellable ? button(ui("取消", "Cancel"), async () => dialog.close()) : null,
    ),
  );
  dialog.append(form);
  if (!cancellable) dialog.oncancel = (e) => e.preventDefault();
  document.body.append(dialog);
  return new Promise((resolve) => {
    dialog.onclose = () => {
      dialog.remove();
      resolve(dialog.returnValue || undefined);
    };
    form.onsubmit = (e) => {
      e.preventDefault();
      if (box.value.trim()) dialog.close(box.value.trim());
    };
    dialog.showModal();
    box.focus();
  });
}

async function login(command: string) {
  if (locked) return;
  locked = true;
  document.getElementById("app")!.hidden = true;
  document.querySelectorAll<HTMLDialogElement>("dialog[open]").forEach((d) => d.close());
  startup.hidden = false;
  startup.textContent = ui("请验证这台电脑", "Verify this computer");
  for (;;) {
    const given = await code(command, startup.textContent!, false);
    try {
      const r = await fetch("/api/enter", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ code: given }),
      });
      if (r.ok) {
        location.reload();
        return;
      }
      startup.textContent = (await r.json()).error || ui("验证码无效，请重新获取", "Invalid code. Request a new one.");
    } catch {
      startup.textContent = ui("连接失败，请检查本机中枢", "Could not connect. Check the local hub.");
    }
  }
}

export async function ask(path: string, body: unknown, show = report): Promise<Record<string, unknown> | undefined> {
  try {
    const r = await fetch("/api/" + path, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
    });
    const answer = await r.json();
    if (r.status === 401) {
      void login(answer.command);
      return;
    }
    if (r.status === 428) {
      const given = await code(answer.command, answer.error || ui("确认操作", "Confirm action"), true);
      if (given) return ask(path, { ...(body as object), code: given }, show);
      return;
    }
    if (!r.ok) {
      show(answer.error || ui("操作没有完成", "Action not completed"));
      return;
    }
    if (path === "chatgpt" && typeof answer.url === "string" && answer.url.startsWith("https://")) {
      const d = tag("dialog", "desk-dialog");
      const open = tag("a", "ds-btn", { href: answer.url, rel: "noreferrer", target: "_blank" }, ui("继续登录 ChatGPT", "Continue with ChatGPT"));
      d.append(
        open,
        button(ui("关闭", "Close"), async () => d.close()),
      );
      d.onclose = () => d.remove();
      document.body.append(d);
      d.showModal();
    }
    show("");
    update();
    return answer;
  } catch {
    show(ui("没收到执行结果，请先核对当前状态。", "No result received. Check the current status before retrying."));
  }
}
// 审批由应用的原生确认框完成，网页会话没有批准权限。
export async function approve(ref: string, version: string) {
  try {
    const response = await fetch("/desktop/approve", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ ref, version }),
    });
    const result = await response.json();
    report(response.ok ? "" : result.error || ui("未能确认，请核对待办。", "Approval failed. Check your inbox."));
  } catch {
    report(ui("没有收到确认结果，请先核对当前待办。", "Approval not confirmed. Check your inbox first."));
  } finally {
    update();
  }
}
export const post = async (path: string, body: unknown) => !!(await ask(path, body));
export async function item<T>(id: string, key: string | number): Promise<T | undefined> {
  try {
    const r = await fetch("/api/page?" + new URLSearchParams({ id, item: String(key) }), {
      signal: AbortSignal.timeout(18000),
    });
    if (r.status === 401) {
      void login((await r.json()).command);
      return;
    }
    if (r.ok) return (await r.json()) as T;
  } catch {
    report(ui("读取详情失败，请重试。", "Could not load details. Try again."));
  }
}

// 页面隐藏时释放事件流。系统 WebView 不支持自定义协议的 SSE 时回退到快照。
export function connect(show: (s: State) => void) {
  let source: EventSource | undefined,
    timer = 0,
    epoch = 0,
    snapshot = "",
    serial = 0;
  const visible = () => document.visibilityState === "visible" && !locked;
  const lost = () => {
    startup.textContent = ui("暂时连不上本机中枢，正在重试…", "Reconnecting to the local hub…");
    report(startup.textContent);
  };
  function accept(data: string) {
    const state = JSON.parse(data) as State;
    if (!Array.isArray(state.pages)) throw new Error("无效的中枢快照");
    if (problem.textContent === startup.textContent && problem.textContent) report("");
    if (data !== snapshot) {
      show(state);
      snapshot = data;
    }
    startup.hidden = true;
  }
  async function refresh() {
    if (!visible()) return;
    const request = ++serial;
    try {
      const r = await fetch("/api/state", { signal: AbortSignal.timeout(8000) });
      const data = await r.text();
      if (request !== serial || !visible()) return;
      if (r.status === 401) {
        source?.close();
        void login(JSON.parse(data).command);
        return;
      }
      if (!r.ok) throw Error();
      accept(data);
    } catch {
      if (request === serial) lost();
    }
  }
  async function start() {
    source?.close();
    source = undefined;
    clearInterval(timer);
    serial++;
    const version = ++epoch;
    if (!visible()) return;
    await refresh();
    if (version !== epoch || !visible()) return;
    let last = 0;
    try {
      const stream = new EventSource("/api/events");
      source = stream;
      stream.onmessage = (e) => {
        if (stream !== source || !visible()) return;
        try {
          serial++;
          accept(e.data);
          last = Date.now();
        } catch {
          lost();
        }
      };
      stream.onerror = () => {
        if (source === stream) {
          last = 0;
          void refresh();
        }
      };
    } catch {
      /* 旧系统仅使用快照 */
    }
    timer = window.setInterval(() => {
      if (Date.now() - last > 15000) void refresh();
    }, 3000);
  }
  update = () => void refresh();
  document.addEventListener("visibilitychange", start);
  void start();
}
