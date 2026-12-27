/// <reference lib="dom" />
import { t } from "./i18n.ts";
import type { ReleaseProfile } from "../packages/delivery/effectTypes.ts";
import type { RemoteTarget } from "../packages/node/remoteFacts.ts";
import { button, note, tag } from "./dom.ts";

export function releaseSettings(project: number, initial: ReleaseProfile[], ask: (body: Record<string, unknown>) => Promise<Record<string, unknown> | undefined>) {
  const root = tag("section", "lab-section", {}, tag("h2", "ds-mono-label", {}, t("releaseTitle")));
  const known = tag("div"), status = note("");
  status.setAttribute("role", "status");
  const field = (label: string, input: HTMLElement) => tag("label", "lab-field", {}, tag("span", "ds-mono-label", {}, label), input);
  const remote = tag("input", "ds-input", { maxlength: "100", value: initial[0]?.remoteName ?? "origin" });
  const ref = note("");
  const mode = tag("select", "ds-input", {}, tag("option", "", { value: "" }, t("releaseChooseBehavior")),
    tag("option", "", { value: "none" }, t("releaseNoneLong")),
    tag("option", "", { value: "auto" }, t("releaseAutoLong")),
    tag("option", "", { value: "manual" }, t("releaseManualLong")),
    tag("option", "", { value: "unknown" }, t("releaseUnknownLong")));
  const environment = tag("input", "ds-input", { maxlength: "100", placeholder: t("releaseEnvExample") });
  const resource = tag("input", "ds-input", { maxlength: "100", placeholder: t("releaseResourceExample") });
  const checks = tag("input", "ds-input", { maxlength: "400", placeholder: t("releaseChecksExample") });
  const build = tag("textarea", "ds-textarea", { rows: "2", maxlength: "4000", placeholder: t("releaseBuildExample") });
  const extras = tag("div", "lab-review-fields", {}, field(t("releaseEnvironment"), environment), field(t("releaseVerifier"), resource), field(t("releaseChecks"), checks), field(t("releaseBuild"), build));
  extras.hidden = true;
  let target: RemoteTarget | undefined;
  let saved = initial;
  const show = (profiles: ReleaseProfile[]) => known.replaceChildren(...profiles.map(one => note([
    one.remoteName, one.ref, { none: t("releaseNone"), auto: t("releaseAuto"), manual: t("releaseManual"), unknown: t("releaseUnknown") }[one.trigger], one.environment,
  ].filter(Boolean).join(" · "))));
  const form = tag("div", "lab-review-fields", {}, field(t("releaseRemoteName"), remote), ref, field(t("releaseBehavior"), mode), extras);
  const sync = () => {
    const requires = mode.value === "auto" || mode.value === "manual";
    extras.hidden = !requires;
    build.closest("label")!.hidden = mode.value !== "manual";
  };
  mode.onchange = sync;
  remote.oninput = () => { target = undefined; ref.textContent = ""; };
  const detect = button(t("releaseResolve"), async () => {
    const remoteName = remote.value.trim();
    const found = await ask({ act: "release_target", project, remoteName });
    if (!found || typeof found.targetKey !== "string" || remote.value.trim() !== remoteName) return;
    target = found as unknown as RemoteTarget;
    ref.textContent = `${target.displayAddress} · ${target.ref}`;
    status.textContent = t("releaseResolved");
  }, { small: true });
  const save = button(t("releaseSave"), async () => {
    if (!target || !mode.value) { status.textContent = t("releaseNeedsTarget"); return; }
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
      status.textContent = next.trigger === "none" ? t("releaseSaved")
        : t("releaseRiskSaved");
    }
  }, { small: true });
  root.append(known, tag("details", "", {}, tag("summary", "lab-home-name", {}, t("releaseConfigure")), form,
    tag("div", "lab-actions", {}, detect, save), status));
  show(initial);
  return root;
}
