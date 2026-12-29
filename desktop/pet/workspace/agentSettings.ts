import type { AppAgentSession } from "../../../backend-ts/src/app/appSessionContract.ts";
import {
  effortsFor,
  modelId,
  settingsProblem,
  type ReplySettings,
  type ReplyModel,
} from "../../../backend-ts/src/app/sessionReplySettings.ts";
import { icon, note, tag } from "../../../backend-ts/src/core/web/dom.ts";
import { currentLanguage } from "../../../backend-ts/src/core/web/i18n.ts";
import { action, spacer } from "./views.ts";
import { agentName } from "./agentList.ts";
import { popup } from "./agentSidebar.ts";

const levels: Record<string, string> = {
  none: "关闭",
  minimal: "最低",
  low: "低",
  medium: "中",
  high: "高",
  xhigh: "很高",
  max: "最高",
  ultra: "极高",
};

export const levelName = (id: string) => currentLanguage() === "zh" ? levels[id] ?? id
  : ({ xhigh: "Extra high", max: "Max", ultra: "Ultra", none: "Off" } as Record<string, string>)[id] ?? id[0].toUpperCase() + id.slice(1);

// 仅格式化常见的模型名，自定义 ID 和实际发送值保持原样。
function displayName(id: string, name?: string) {
  if (name) return name;
  if (["sonnet", "opus", "haiku"].includes(id)) return "Claude " + id[0].toUpperCase() + id.slice(1);
  return id.replace(
    /^gpt-(\d+(?:\.\d+)?)(?:-(sol|astra|mini|codex|pro))?$/,
    (_, version, kind) => "GPT-" + version + (kind ? " " + kind[0].toUpperCase() + kind.slice(1) : ""),
  );
}

export function agentSettings(change: (next: ReplySettings) => void) {
  const trigger = action("模型与思考强度", () => {});
  const menu = tag("div", "agent-menu agent-preferences");
  const { wrap, close } = popup(trigger, menu);
  wrap.classList.add("agent-model");
  const warning = note("");
  const reset = action("沿用原设置", () => choose({}));
  const hint = tag("div", "line agent-limit", { hidden: "" }, warning, reset);
  let snapshot = "",
    reasoning = false;

  function choose(next: ReplySettings) {
    close();
    change(next);
  }
  function option(label: string, selected: boolean, run: () => void) {
    const button = action(label, run);
    button.setAttribute("aria-pressed", String(selected));
    button.replaceChildren(tag("span", "cut", {}, label), spacer());
    if (selected) button.append(icon("check", 14));
    return button;
  }
  function show(s: AppAgentSession, changes: ReplySettings) {
    const can: (NonNullable<AppAgentSession["continuation"]> & { models?: ReplyModel[]; directSettings?: ReplySettings }) | undefined = s.continuation;
    const original = can?.directSettings;
    const settings = original && (!changes.model || changes.model === original.model) ? { ...original, ...changes } : changes;
    const signature = JSON.stringify([s.subject_key, s.agent, can, changes]);
    if (snapshot === signature) return !hint.hidden;
    snapshot = signature;
    const codex = s.agent === "codex",
      // agy 的思考强度写在模型名里，只有模型一栏。
      agy = s.agent === "antigravity",
      supported = codex || agy || s.agent === "claude";
    const both = agy ? "模型" : "模型与思考强度",
      what = agy ? "模型" : "模型和思考强度";
    const choices = can?.models;
    const selected = choices?.find((m) => settings.model ? m.id === settings.model : original && m.isDefault);
    const problem = Object.values(changes).some(Boolean) && settingsProblem(s.agent, { ...settings, model: settings.model ?? selected?.id }, choices);
    warning.textContent = problem || "";
    hint.hidden = !problem;
    const label = settings.model ? displayName(settings.model, selected?.name) : agentName(s.agent);
    const level = settings.effort ? levelName(settings.effort) : "默认";
    const fast = settings.speed === "fast";
    trigger.title = [settings.model || "沿用原模型", !agy && "思考强度 · " + level, fast && "Fast", "沿用原会话权限"]
      .filter(Boolean)
      .join(" · ");
    trigger.setAttribute(
      "aria-label",
      [supported ? both : "会话信息", label, !agy && level, fast && "Fast"].filter(Boolean).join(" · "),
    );
    trigger.replaceChildren(
      tag("span", "cut", {}, label),
      ...(supported && !agy ? [tag("span", "agent-depth", {}, level)] : []),
      ...(fast ? [icon("zap", 14)] : []),
      icon("chevron-down", 13),
    );
    if (!choices || !supported) {
      const reason =
        can?.delivery === "live"
          ? `请在原窗口调整${what}。`
          : can?.held_by && can.reason
            ? can.reason
            : can?.busy || !can?.can_reply
              ? "等这一轮结束后再调整设置。"
              : `请更新原电脑上的玄武，再调整${what}。`;
      menu.replaceChildren(tag("div", "agent-caption", {}, supported ? reason : "沿用原会话设置。"));
      return !!problem;
    }

    function setModel(id?: string) {
      const next = choices?.find((m) => m.id === id);
      choose({
        ...(id ? { model: id } : {}),
        ...(settings.effort && effortsFor(s.agent, next).includes(settings.effort) ? { effort: settings.effort } : {}),
        ...(settings.speed && !(fast && next?.fast === false) ? { speed: settings.speed } : {}),
      });
    }
    const custom = tag("input", "ds-input", {
      placeholder: "模型 ID",
      maxlength: "100",
      "aria-label": "自定义模型",
      autocomplete: "off",
      spellcheck: "false",
    });
    custom.value = !selected ? (settings.model ?? "") : "";
    const apply = action("使用", () => {
      const id = custom.value.trim();
      if (modelId.test(id) && id !== "codex-default") setModel(id);
      else {
        custom.setCustomValidity("请填写有效的模型 ID");
        custom.reportValidity();
      }
    });
    custom.oninput = () => custom.setCustomValidity("");
    custom.onkeydown = (e) => {
      if (e.key === "Enter" && !e.isComposing) {
        e.preventDefault();
        apply.click();
      }
    };
    const field = tag("div", "line agent-custom", { hidden: "" }, custom, apply);
    const other = action("自定义模型…", () => {
      other.hidden = true;
      field.hidden = false;
      custom.focus();
    });
    const models = tag(
      "div",
      "agent-scroll",
      {},
      option("沿用原模型", !settings.model, () => setModel()),
      ...choices.map((m) => {
        const button = option(displayName(m.id, m.name), settings.model === m.id, () => setModel(m.id));
        button.title = m.id;
        return button;
      }),
      // agy 只认它列出来的，填别的没用。
      ...(agy && choices.length ? [] : [other, field]),
    );
    const strengths = tag(
      "div",
      "agent-scroll",
      {},
      option("默认", !settings.effort, () => choose({ ...settings, effort: undefined })),
      ...effortsFor(s.agent, selected).map((id) =>
        option(levelName(id), settings.effort === id, () => choose({ ...settings, effort: id })),
      ),
    );
    const modelTab = action("模型", () => select(false));
    const effortTab = action("思考强度", () => select(true));
    function select(depth: boolean) {
      reasoning = depth;
      modelTab.setAttribute("aria-pressed", String(!depth));
      effortTab.setAttribute("aria-pressed", String(depth));
      models.hidden = depth;
      strengths.hidden = !depth;
    }
    select(reasoning);
    if (agy) models.hidden = false;
    menu.replaceChildren(
      ...(agy ? [models] : [tag("div", "line agent-setting-tabs", {}, modelTab, effortTab), models, strengths]),
    );
    if (codex) {
      const speed = action("Fast", () => choose({ ...settings, speed: fast ? "standard" : "fast" }));
      speed.classList.add("agent-speed");
      speed.setAttribute("role", "switch");
      speed.setAttribute("aria-checked", String(fast));
      speed.disabled = selected?.fast === false;
      speed.title = speed.disabled ? "这个模型不支持 Fast" : "加快回复，可能增加用量";
      speed.replaceChildren(
        icon("zap", 15),
        "Fast",
        spacer(),
        tag("span", "agent-speed-state", {}, speed.disabled ? "不可用" : settings.speed ? "" : "默认"),
        tag("span", "switch", { "aria-checked": String(fast), "aria-hidden": "true" }),
      );
      menu.append(speed);
    }
    if (Object.values(changes).some(Boolean)) menu.append(action("恢复原设置", () => choose({}), "", "agent-restore"));
    return !!problem;
  }
  return { show, close, hint, wrap };
}
