import type { AppAgentSession } from "../../../backend-ts/src/app/appSessionContract.ts";
import {
  effortsFor,
  modelId,
  settingsProblem,
  type ReplySettings,
  type ReplyModel,
} from "../../../backend-ts/src/app/sessionReplySettings.ts";
import { icon, note, tag } from "../../../backend-ts/src/core/web/dom.ts";
import { action, spacer } from "./views.ts";
import { agentName } from "./agentList.ts";
import { popup } from "./agentSidebar.ts";
import { locale, t } from "../../../backend-ts/src/core/web/i18n.ts";
import { bindButton, ui } from "./ui.ts";

const levels: Record<string, [string, string]> = {
  none: ["关闭", "Off"],
  minimal: ["最低", "Minimal"],
  low: ["低", "Low"],
  medium: ["中", "Medium"],
  high: ["高", "High"],
  xhigh: ["很高", "Extra high"],
  max: ["最高", "Max"],
  ultra: ["极高", "Ultra"],
};

export const levelName = (id: string) => levels[id] ? ui(...levels[id]) : id;

// 共享校验器只返回中文提示。仅翻译这里识别的错误，模型名和远端原话保持不变。
const warnings: Record<string, string> = {
  "这次续聊只能沿用原设置，请在原会话里调整。": "Change settings in the original session.",
  "模型名称不对": "Invalid model ID.",
  "这个模型现在用不了，请重新选": "This model is unavailable. Pick another model.",
  "只有 Codex 可以设置速度": "Only Codex supports speed settings.",
  "这个模型不支持 Fast": "This model does not support Fast.",
  "这个模型不支持所选的思考强度": "This model does not support the selected reasoning effort.",
};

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
  const trigger = action(ui("模型与思考强度", "Model and reasoning effort"), () => {});
  const menu = tag("div", "agent-menu agent-preferences");
  const { wrap, close } = popup(trigger, menu);
  wrap.classList.add("agent-model");
  const warning = note("");
  const reset = action("沿用原设置", () => choose({}));
  bindButton(reset, () => ui("沿用原设置", "Keep original settings"));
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
    const signature = JSON.stringify([locale(), s.subject_key, s.agent, can, changes]);
    if (snapshot === signature) return !hint.hidden;
    snapshot = signature;
    const codex = s.agent === "codex",
      // agy 的思考强度写在模型名里，只有模型一栏。
      agy = s.agent === "antigravity",
      supported = codex || agy || s.agent === "claude";
    const both = agy ? ui("模型", "Model") : ui("模型与思考强度", "Model and reasoning effort");
    const what = agy ? ui("模型", "model") : ui("模型和思考强度", "model and reasoning effort");
    const choices = can?.models;
    const selected = choices?.find((m) => settings.model ? m.id === settings.model : original && m.isDefault);
    const problem = Object.values(changes).some(Boolean) && settingsProblem(s.agent, { ...settings, model: settings.model ?? selected?.id }, choices);
    warning.textContent = problem ? ui(problem, warnings[problem] ?? problem) : "";
    hint.hidden = !problem;
    const label = settings.model ? displayName(settings.model, selected?.name) : agentName(s.agent);
    const level = settings.effort ? levelName(settings.effort) : t("defaultLabel");
    const fast = settings.speed === "fast";
    trigger.title = [
      settings.model || ui("沿用原模型", "Keep original model"),
      !agy && ui("思考强度 · ", "Reasoning effort · ") + level,
      fast && "Fast",
      ui("沿用原会话权限", "Original session permissions"),
    ]
      .filter(Boolean)
      .join(" · ");
    trigger.setAttribute(
      "aria-label",
      [supported ? both : ui("会话信息", "Session details"), label, !agy && level, fast && "Fast"].filter(Boolean).join(" · "),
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
          ? ui(`请在原窗口调整${what}。`, `Change the ${what} in the original window.`)
          : can?.held_by && can.reason
            ? can.reason
            : can?.busy || !can?.can_reply
              ? ui("等这一轮结束后再调整设置。", "Wait until the current turn finishes to change settings.")
              : ui(`请更新原电脑上的玄武，再调整${what}。`, `Update Xuanwu on the original computer to change the ${what}.`);
      menu.replaceChildren(tag("div", "agent-caption", {}, supported ? reason : ui("沿用原会话设置。", "Using original session settings.")));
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
      placeholder: ui("模型 ID", "Model ID"),
      maxlength: "100",
      "aria-label": ui("自定义模型", "Custom model"),
      autocomplete: "off",
      spellcheck: "false",
    });
    custom.value = !selected ? (settings.model ?? "") : "";
    const apply = action(ui("使用", "Apply"), () => {
      const id = custom.value.trim();
      if (modelId.test(id) && id !== "codex-default") setModel(id);
      else {
        custom.setCustomValidity(ui("请填写有效的模型 ID", "Enter a valid model ID."));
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
    const other = action(ui("自定义模型…", "Custom model…"), () => {
      other.hidden = true;
      field.hidden = false;
      custom.focus();
    });
    const models = tag(
      "div",
      "agent-scroll",
      {},
      option(ui("沿用原模型", "Keep original model"), !settings.model, () => setModel()),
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
      option(t("defaultLabel"), !settings.effort, () => choose({ ...settings, effort: undefined })),
      ...effortsFor(s.agent, selected).map((id) =>
        option(levelName(id), settings.effort === id, () => choose({ ...settings, effort: id })),
      ),
    );
    const modelTab = action(ui("模型", "Model"), () => select(false));
    const effortTab = action(ui("思考强度", "Reasoning effort"), () => select(true));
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
      speed.title = speed.disabled ? ui("这个模型不支持 Fast", "This model does not support Fast.") : ui("加快回复，可能增加用量", "Faster replies may increase usage.");
      speed.replaceChildren(
        icon("zap", 15),
        "Fast",
        spacer(),
        tag("span", "agent-speed-state", {}, speed.disabled ? ui("不可用", "Unavailable") : settings.speed ? "" : t("defaultLabel")),
        tag("span", "switch", { "aria-checked": String(fast), "aria-hidden": "true" }),
      );
      menu.append(speed);
    }
    if (Object.values(changes).some(Boolean)) menu.append(action(ui("恢复原设置", "Restore settings"), () => choose({}), "", "agent-restore"));
    return !!problem;
  }
  return { show, close, hint, wrap };
}
