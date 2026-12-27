/// <reference lib="dom" />
import type { ReleaseProfile } from "../packages/delivery/effectTypes.ts";
import type { RemoteTarget } from "../packages/node/remoteFacts.ts";
import { button, note, tag } from "./dom.ts";

export function releaseSettings(project: number, initial: ReleaseProfile[], ask: (body: Record<string, unknown>) => Promise<Record<string, unknown> | undefined>) {
  const root = tag("section", "lab-section", {}, tag("h2", "ds-mono-label", {}, "推送和上线"));
  const known = tag("div"), status = note("");
  status.setAttribute("role", "status");
  const field = (label: string, input: HTMLElement) => tag("label", "lab-field", {}, tag("span", "ds-mono-label", {}, label), input);
  const remote = tag("input", "ds-input", { maxlength: "100", value: initial[0]?.remoteName ?? "origin" });
  const ref = note("");
  const mode = tag("select", "ds-input", {}, tag("option", "", { value: "" }, "选择推送后的行为"),
    tag("option", "", { value: "none" }, "只推送，不触发上线"),
    tag("option", "", { value: "auto" }, "推送触发自动上线"),
    tag("option", "", { value: "manual" }, "需要另外上线"),
    tag("option", "", { value: "unknown" }, "还没核清"));
  const environment = tag("input", "ds-input", { maxlength: "100", placeholder: "例如 dev" });
  const resource = tag("input", "ds-input", { maxlength: "100", placeholder: "执行机已登记的核对地址名称" });
  const checks = tag("input", "ds-input", { maxlength: "400", placeholder: "要通过的检查，用空格隔开" });
  const build = tag("textarea", "ds-textarea", { rows: "2", maxlength: "4000", placeholder: "打包输入相对路径，每行一个" });
  const extras = tag("div", "lab-review-fields", {}, field("环境", environment), field("上线核对", resource), field("检查项", checks), field("打包输入", build));
  extras.hidden = true;
  let target: RemoteTarget | undefined;
  let saved = initial;
  const show = (profiles: ReleaseProfile[]) => known.replaceChildren(...profiles.map(one => note([
    one.remoteName, one.ref, { none: "只推送", auto: "推送自动上线", manual: "另行上线", unknown: "未核清" }[one.trigger], one.environment,
  ].filter(Boolean).join(" · "))));
  const form = tag("div", "lab-review-fields", {}, field("远端名称", remote), ref, field("推送会发生什么", mode), extras);
  const sync = () => {
    const requires = mode.value === "auto" || mode.value === "manual";
    extras.hidden = !requires;
    build.closest("label")!.hidden = mode.value !== "manual";
  };
  mode.onchange = sync;
  remote.oninput = () => { target = undefined; ref.textContent = ""; };
  const detect = button("核对实际地址", async () => {
    const remoteName = remote.value.trim();
    const found = await ask({ act: "release_target", project, remoteName });
    if (!found || typeof found.targetKey !== "string" || remote.value.trim() !== remoteName) return;
    target = found as unknown as RemoteTarget;
    ref.textContent = `${target.displayAddress} · ${target.ref}`;
    status.textContent = "已核对地址，尚未登记。";
  }, { small: true });
  const save = button("保存上线资料", async () => {
    if (!target || !mode.value) { status.textContent = "先核对实际地址，再选推送后的行为。"; return; }
    const details = mode.value === "auto" || mode.value === "manual";
    const value = await ask({
      act: "release_profile", project, profile: {
        remoteName: remote.value.trim(), targetKey: target.targetKey, ref: target.ref, trigger: mode.value,
        ...(details ? { environment: environment.value.trim(), verify: { adapter: "version-json", resource: resource.value.trim(), checks: checks.value.trim().split(/\s+/).filter(Boolean) } } : {}),
        ...(mode.value === "manual" ? { build: { paths: build.value.split(/\r?\n/).map(line => line.trim()).filter(Boolean) } } : {}),
      },
    });
    if (value && typeof value.revision === "number") {
      const next = value as unknown as ReleaseProfile;
      saved = [next, ...saved.filter(one => one.targetKey !== next.targetKey || one.ref !== next.ref || one.environment !== next.environment)];
      show(saved);
      status.textContent = next.trigger === "none" ? "资料已保存。推送前仍需确认这次的范围。"
        : "资料已保存。请先在手机或桌宠核对这版上线风险。";
    }
  }, { small: true });
  root.append(known, tag("details", "", {}, tag("summary", "lab-home-name", {}, "设置推送和上线"), form,
    tag("div", "lab-actions", {}, detect, save), status));
  show(initial);
  return root;
}
