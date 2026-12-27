/// <reference lib="dom" />
import { t } from "./i18n.ts";
import { button, code, type Kid, note, row, section, tag } from "./dom.ts";
import type { AccountId, ToolId, ToolView } from "./setup.ts";
import type { State } from "./state.ts";

type Post = (path: string, body: unknown) => Promise<boolean>;
const NAMES: Record<ToolId, string> = { codex: "Codex", claude: "Claude", herdr: "herdr", dws: "dws", "lark-cli": "lark-cli" };
const why = (id: ToolId) => ({ codex: t("whyCodex"), claude: t("whyClaude"), herdr: t("whyHerdr"), dws: t("whyDws"), "lark-cli": t("whyLark") })[id];
export const isAccount = (id: string): id is AccountId => id === "dingtalk" || id === "feishu-user";
const pill = (tone: string, text: string) => tag("span", "ds-status-pill", { "data-tone": tone }, text);

/** 装工具：缺哪个点哪个。来源都写死在玄武里。 */
export function toolsTab(s: State, post: Post): Kid[] {
  if (!s.setup) return [tag("section", "lab-section", {}, note(t("toolsDemo")))];
  const { tools } = s.setup;
  if (!tools) return [tag("section", "lab-section", {}, note(t("checkingTools")))];
  return [
    section(t("tools"), tools.map(one => row(NAMES[one.id], [note(why(one.id)), ...trouble(one)], [state(one, post)])), ""),
    tag("section", "lab-section", {}, note(t("toolsHint")), button(t("checkAgain"), () => post("setup", { act: "look" }), { small: true })),
  ];
}
const trouble = (one: ToolView): Kid[] => [
  !one.ready && one.needsNode ? note(t("needsNode")) : null, one.problem && !one.state ? note(one.problem) : null, one.state && one.output ? code(one.output) : null];
const state = (one: ToolView, post: Post) => one.ready ? pill("ok", one.version || t("installed")) : one.state === "running" ? pill("running", t("installing"))
  : button(one.state === "failed" ? t("tryAgain") : t("install"), () => post("setup", { act: "install", id: one.id }), { small: true, off: one.needsNode });

/** 接钉钉、飞书：缺工具就装，没登录就登，再认出哪个号是你。走到哪一步由后台说了算。 */
export function accountFlow(id: AccountId, name: string, s: State, post: Post, byHand?: () => void): HTMLElement | null {
  const now = s.setup?.accounts[id];
  if (!now) return null;
  const again = (text = t("tryAgain")) => button(text, () => post("setup", { act: "sign", id }), { small: true });
  const cancel = button(t("cancel"), () => post("setup", { act: "cancel", id }), { icon: "x", small: true });
  const connect = (text: string) => button(text, async () => { if (await post("plug", { id, on: true, ...(now.self ? { self: now.self } : {}) })) await post("setup", { act: "cancel", id }); }, { icon: "check", small: true });
  const manual = byHand && button(t("enterByHand"), async () => { await post("setup", { act: "cancel", id }); byHand(); }, { small: true });
  const actions = (...kids: Kid[]) => tag("div", "lab-actions", {}, ...kids);
  const box = (...kids: Kid[]) => tag("div", "lab-field", { "aria-live": "polite" }, ...kids);
  switch (now.step) {
    case "tool": {
      const tool = s.setup!.tools?.find(one => one.id === now.tool);
      return box(note(t("toolFirst", NAMES[now.tool!])), now.output ? note(now.output) : null, ...(tool ? trouble(tool) : []),
        actions(tool?.ready ? again(t("proceed")) : tool ? state(tool, post) : button(t("checkAgain"), () => post("setup", { act: "look" }), { small: true }), cancel));
    }
    case "login": return box(note(now.link ? t("accountOpen", name) : t("startingLogin", name)), now.output ? code(now.output) : null,
      actions(now.link ? tag("a", "ds-btn ds-btn--sm lab-link", { href: now.link, target: "_blank", rel: "noreferrer" }, t("openLink")) : null, cancel));
    case "code": return box(note(t("sendCode", name)), tag("code", "lab-code", {}, now.code!), actions(button(t("copy"), () => navigator.clipboard.writeText(now.code!), { small: true }), pill("running", t("waitingCode")), manual, cancel));
    case "found": return box(note(t("isThisYou", now.name || now.self!)), actions(connect(t("thatsMe")), again(t("notMe")), cancel));
    case "ready": return box(note(t("accountReady", name)), actions(connect(t("connect")), cancel));
    case "failed": return box(now.output ? code(now.output) : null, actions(again(), manual, cancel));
  }
}
