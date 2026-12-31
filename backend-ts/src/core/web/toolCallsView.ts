/// <reference lib="dom" />
import { button, clockText, icon, note, tag } from "./dom.ts";
import { locale, t, type Message } from "./i18n.ts";
import type { ToolDetail, ToolSummary } from "./history.ts";

const states: Record<ToolSummary["status"], [Message, string]> = {
  success: ["callSuccess", "ok"], failed: ["callFailure", "error"], pending: ["callPending", "warn"],
  running: ["callRunning", "running"], cancelled: ["cancelled", "warn"], skipped: ["callSkipped", "idle"],
  unknown: ["unknownResult", "idle"],
};

function elapsed(ms: number): string {
  const unit = (value: number, unit: string) => new Intl.NumberFormat(locale(), { style: "unit", unit, maximumFractionDigits: 3 }).format(value);
  if (ms < 1000) return unit(ms, "millisecond");
  if (ms < 60_000) return unit(ms / 1000, "second");
  const minutes = unit(Math.floor(ms / 60_000), "minute");
  return ms % 60_000 ? minutes + " " + unit(ms % 60_000 / 1000, "second") : minutes;
}

function summary(call: ToolSummary) {
  const [label, tone] = states[call.status] ?? states.unknown;
  const time = call.durationMs === undefined ? t("callNoData") : elapsed(call.durationMs);
  return tag("summary", "", {}, icon("chevron-right", 13), tag("code", "lab-call-name", {}, call.name),
    tag("span", "lab-call-ms", { title: t("callElapsed", time) }, call.durationMs === undefined ? t("callElapsed", time) : time),
    tag("span", "ds-status-pill", { "data-tone": tone }, t(label)));
}

// 传参和结果都是外部内容，即使是 HTML 或 Markdown 也只能按纯文本显示。
function fields(call: ToolDetail) {
  const value = (title: string, text: string | undefined) => tag("div", "lab-call-field", {},
    tag("span", "ds-mono-label", {}, title),
    text ? tag("pre", "lab-code lab-code--lines", { tabindex: "0", "aria-label": title }, text)
      : note(text === undefined ? t("callNoData") : t("callEmpty")));
  const result = t("callResult") + (call.images ? t("imageCount", call.images) : "");
  const date = new Date(call.at);
  const nodes = [
    tag("div", "lab-call-meta", {}, t("callTime"), tag("time", "", { datetime: date.toISOString(), title: date.toLocaleString(locale()) }, clockText(call.at, true)),
      call.job ? tag("code", "", {}, call.job) : null),
    value(t("callArgs"), JSON.stringify(call.args, null, 2)), value(result, call.result),
  ];
  if (call.receipt !== undefined) nodes.push(value(t("callReceipt"), call.receipt));
  if (call.truncated) nodes.push(note(t("callShort")));
  return nodes;
}

/** 只在用户展开某次调用后读取详情。每个对话视图独立记住展开项，最多缓存最近 16 次读取。 */
export function toolCallsView() {
  const groups = new Set<number>(), expanded = new Set<string>();
  const cache = new Map<string, Promise<ToolDetail>>();
  function row(line: number, call: ToolSummary) {
    const id = [line, call.id, call.at, call.name].join("/");
    const version = [id, call.status, call.durationMs].join("/");
    const body = tag("div", "lab-call-body", { "aria-live": "polite" });
    const item = tag("details", "lab-call", { "data-status": call.status }, summary(call), body);
    let loaded = false;
    async function load() {
      if (loaded) return;
      loaded = true;
      let data = cache.get(version);
      if (!data) {
        body.replaceChildren(note(t("callLoading")));
        data = fetch("/api/talk?" + new URLSearchParams({ line: String(line), call: String(call.id) }), {
          signal: AbortSignal.timeout(15_000), cache: "no-store",
        }).then(async response => {
          if (!response.ok) throw new Error();
          const detail = await response.json() as ToolDetail;
          if (detail.id !== call.id || detail.name !== call.name || detail.at !== call.at) throw new Error();
          return detail;
        });
        cache.set(version, data);
        if (cache.size > 16) cache.delete(cache.keys().next().value!);
      }
      try {
        const detail = await data;
        if (item.isConnected) body.replaceChildren(...fields(detail));
      } catch {
        if (data === cache.get(version)) cache.delete(version);
        loaded = false;
        body.replaceChildren(note(t("callLoadError")), button(t("retry"), load, { small: true }));
      }
    }
    item.open = expanded.has(id);
    item.ontoggle = () => {
      if (!item.isConnected) return;
      if (!item.open) { expanded.delete(id); return; }
      expanded.add(id);
      return load();
    };
    if (item.open) void load();
    return item;
  }
  return (line: number, calls: ToolSummary[]) => {
    const failed = calls.filter(call => call.status === "failed").length;
    const pending = calls.filter(call => call.status === "pending").length;
    const box = tag("details", "lab-did lab-calls", {},
      tag("summary", "", {}, icon("chevron-right", 13), tag("span", "", {}, t("callsTitle", calls.length)),
        failed ? tag("span", "lab-calls-failed", {}, t("callsFailed", failed)) : null,
        pending ? tag("span", "lab-calls-pending", {}, t("callsPending", pending)) : null));
    let built = false;
    function show() {
      if (built) return;
      built = true;
      box.append(tag("div", "lab-call-list", {}, ...calls.map(call => row(line, call))));
    }
    box.open = groups.has(line);
    box.ontoggle = () => {
      if (!box.isConnected) return;
      if (box.open) { groups.add(line); show(); }
      else groups.delete(line);
    };
    if (box.open) show();
    return box;
  };
}
