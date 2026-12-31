/// <reference lib="dom" />
import { localize, t } from "./i18n.ts";
import type { AppSubjectCommits, AppSubjectDetail, AppSubjectReceipt, AppSubjectReview } from "../../app/appSubjectsContract.ts";
import { button, note, prose, tag } from "./dom.ts";

export async function subject<T>(url: string, body?: object): Promise<T> {
  const answer = await fetch(url, { cache: "no-store", signal: AbortSignal.timeout(18_000), ...(body ? {
    method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body),
  } : {}) });
  const data = await answer.json().catch(() => undefined);
  if (!answer.ok) throw new ResponseError(data?.error ?? t("subjectNoReply"));
  return data as T;
}
class ResponseError extends Error {}
export const subjectError = (error: unknown) => error instanceof ResponseError ? error.message : t("subjectRetry");
const commitsUrl = (key: string) => `/api/subjects?view=commits&key=${encodeURIComponent(key)}`;
const detailUrl = (id: string) => `/api/subjects?key=${encodeURIComponent(`delivery:${id}`)}`;
const labeled = (label: string, control: HTMLElement) => tag("label", "lab-field", {}, tag("span", "ds-mono-label", {}, label), control);

type PendingStorage = Pick<Storage, "getItem" | "setItem" | "removeItem">;
async function pendingIntent(key: string, payload: object, storage: PendingStorage) {
  const hash = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(JSON.stringify(payload)));
  const fingerprint = Array.from(new Uint8Array(hash), byte => byte.toString(16).padStart(2, "0")).join("");
  const storeKey = `xuanwu:review:${key}:${fingerprint}`;
  const id = storage.getItem(storeKey) ?? crypto.randomUUID();
  storage.setItem(storeKey, id);
  return { id, storeKey };
}

export async function pendingId(key: string, payload: object): Promise<string> {
  return (await pendingIntent(key, payload, sessionStorage)).id;
}

/** 没收到回执时保留原编号；已收下后再发同一句，就是新的请求。 */
export async function submitIntent<T>(key: string, payload: object, submit: (id: string) => Promise<T>, storage: PendingStorage = sessionStorage): Promise<T> {
  const { id, storeKey } = await pendingIntent(key, payload, storage);
  const result = await submit(id);
  if (storage.getItem(storeKey) === id) storage.removeItem(storeKey);
  return result;
}

/** 会话转录刷新时，同一个选版表单保留焦点和输入。 */
export function reviewRequestPanel(key: string, go: (id: string) => void): HTMLElement {
  const summary = tag("summary", "lab-home-name", {}, t("reviewRequest"));
  const panel = tag("details", "lab-turn", {}, summary);
  const commits = tag("select", "ds-input"), base = tag("input", "ds-input", { maxlength: "64", autocomplete: "off" });
  const requirements = tag("textarea", "ds-input", { rows: "2", maxlength: "1000" });
  const paths = tag("textarea", "ds-input", { rows: "2", maxlength: "4000", placeholder: t("reviewPathPlaceholder") });
  const status = note(""), branch = note("");
  status.setAttribute("role", "status");
  let loading = false, version = "";
  const load = async () => {
    if (loading) return;
    loading = true;
    version = "";
    send.disabled = true;
    status.textContent = t("reviewLoadingCommits");
    try {
      const got = await subject<AppSubjectCommits>(commitsUrl(key));
      if (!panel.isConnected) return;
      version = got.version;
      branch.textContent = got.branch?.replace(/^refs\/heads\//, "") ?? t("reviewDetached");
      commits.replaceChildren(tag("option", "", { value: "" }, t("reviewChoose")), ...got.commits.map(one =>
        tag("option", "", { value: one.sha }, `${one.sha.slice(0, 12)}  ${one.title}`)));
      status.textContent = got.commits.length ? "" : t("watchNoCommits");
      send.disabled = !got.commits.length;
    } catch (error) { status.textContent = subjectError(error); }
    finally { loading = false; }
  };
  const send = button(t("reviewStart"), async () => {
    const sha = commits.value, want = requirements.value.trim(), files = paths.value.split(/\r?\n/).map(one => one.trim()).filter(Boolean);
    if (!version || !sha || !want) { status.textContent = t("reviewRequirementsMissing"); return; }
    const body: Omit<AppSubjectReview, "requestId"> = {
      op: "review", subjectKey: key, version, sha, requirements: [want],
      ...(files.length ? { paths: [...new Set(files)] } : {}), ...(base.value.trim() ? { baseSha: base.value.trim() } : {}),
    };
    status.textContent = t("reviewSubmitting");
    try {
      const requestId = await pendingId(key, body);
      let receipt: AppSubjectReceipt;
      try { receipt = await subject<AppSubjectReceipt>("/api/subject", { ...body, requestId }); }
      catch (error) {
        if (error instanceof ResponseError) throw error;
        receipt = await subject<AppSubjectReceipt>(`/api/subject-receipt?requestId=${encodeURIComponent(requestId)}`).catch(() => { throw error; });
      }
      status.textContent = t("reviewSubmitted");
      if (panel.isConnected && "deliveryId" in receipt.result) go(receipt.result.deliveryId);
    } catch (error) { status.textContent = subjectError(error); }
  }, { small: true });
  send.disabled = true;
  panel.append(tag("div", "lab-review-fields", {}, branch, labeled(t("reviewChooseLabel"), commits), labeled(t("reviewRequirements"), requirements), labeled(t("reviewPaths"), paths),
    labeled(t("reviewBaseEntry"), base), tag("div", "lab-actions", {}, send, button(t("watchReloadVersions"), load, { small: true })), status));
  panel.ontoggle = () => { if (panel.open && !version) void load(); };
  return panel;
}

export function reviewResultPanel(version: () => string | undefined, go: (to: string) => void) {
  const root = tag("section", "lab-home"), body = tag("article", "lab-home-box");
  const title = tag("h1"), back = button("", async () => go(""), { small: true });
  root.append(tag("header", "lab-home-head", {}, title, back), body);
  localize(() => { title.textContent = t("reviewTitle"); back.textContent = t("home"); });
  let last = "", generation = 0;
  return { root, side: tag("div"), open: () => false, show(_view: unknown, id: string) {
    const key = `${id}:${version() ?? ""}`;
    if (!id || key === last) return;
    last = key;
    const mine = ++generation;
    body.replaceChildren(note(t("reviewReading")));
    void subject<AppSubjectDetail>(detailUrl(id)).then(({ row }) => {
      if (mine !== generation) return;
      const result = row.result;
      const source = row.sourceKey;
      body.replaceChildren(tag("header", "", {}, tag("h2", "", {}, row.title),
        source ? button(t("watchSource"), async () => go(`remote/${encodeURIComponent(source)}`), { small: true }) : null),
      tag("div", "lab-review-body", {},
        !result && row.summary ? note(row.summary) : null, row.uncertainReason ? note(row.uncertainReason) : null,
        result ? tag("section", "", {},
          tag("p", "", {}, t("reviewReviewed"), tag("code", "lab-code", {}, result.oid)),
          tag("p", "", {}, result.base ? t("reviewBase") : t("reviewRootCommit"), result.base ? tag("code", "lab-code", {}, result.base) : null)) : null,
        result ? tag("section", "", {}, tag("h3", "ds-mono-label", {}, t("reviewScope")), ...result.requirements.map(note)) : null,
        result ? tag("section", "", {}, tag("h3", "ds-mono-label", {}, t("reviewFindings")),
          result.text ? prose(result.text) : null,
          ...result.findings.map(one => tag("p", "", {}, one.side === "base" ? t("reviewFindingBase") : null, tag("code", "lab-code", {}, `${one.path}:${one.line}`), " ", one.text)),
          result.text || result.findings.length ? null : note(t("reviewNoFindings"))) : null,
        result ? tag("section", "", {}, tag("h3", "ds-mono-label", {}, t("reviewUnchecked")), ...result.unchecked.map(note)) : null));
    }).catch(error => {
      if (mine === generation) body.replaceChildren(note(subjectError(error)), button(t("tryAgain"), async () => { last = ""; this.show(undefined, id); }, { small: true }));
    });
  } };
}
