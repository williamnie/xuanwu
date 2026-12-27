/// <reference lib="dom" />
import type { AppSubjectCommits, AppSubjectDetail, AppSubjectReceipt, AppSubjectReview } from "../../app/appSubjectsContract.ts";
import { button, note, tag } from "./dom.ts";

export async function subject<T>(url: string, body?: object): Promise<T> {
  const answer = await fetch(url, { cache: "no-store", signal: AbortSignal.timeout(18_000), ...(body ? {
    method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body),
  } : {}) });
  const data = await answer.json().catch(() => undefined);
  if (!answer.ok) throw new ResponseError(data?.error ?? "没有收到玄武的回话");
  return data as T;
}
class ResponseError extends Error {}
export const subjectError = (error: unknown) => error instanceof ResponseError ? error.message : "没收到回话。可以用原请求再查一次。";
const commitsUrl = (key: string) => `/api/subjects?view=commits&key=${encodeURIComponent(key)}`;
const detailUrl = (id: string) => `/api/subjects?key=${encodeURIComponent(`delivery:${id}`)}`;
const labeled = (label: string, control: HTMLElement) => tag("label", "lab-field", {}, tag("span", "ds-mono-label", {}, label), control);

export async function pendingId(key: string, payload: object): Promise<string> {
  const hash = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(JSON.stringify(payload)));
  const fingerprint = Array.from(new Uint8Array(hash), byte => byte.toString(16).padStart(2, "0")).join("");
  const storeKey = `xuanwu:review:${key}:${fingerprint}`;
  const id = sessionStorage.getItem(storeKey) ?? crypto.randomUUID();
  sessionStorage.setItem(storeKey, id);
  return id;
}

/** 会话转录刷新时，同一个选版表单保留焦点和输入。 */
export function reviewRequestPanel(key: string, go: (id: string) => void): HTMLElement {
  const summary = tag("summary", "lab-home-name", {}, "帮我独立看看");
  const panel = tag("details", "lab-turn", {}, summary);
  const commits = tag("select", "ds-input"), base = tag("input", "ds-input", { maxlength: "64", autocomplete: "off" });
  const requirements = tag("textarea", "ds-input", { rows: "2", maxlength: "1000" });
  const paths = tag("textarea", "ds-input", { rows: "2", maxlength: "4000", placeholder: "留空就看这个提交动过的文件" });
  const status = note(""), branch = note("");
  status.setAttribute("role", "status");
  let loading = false, version = "";
  const load = async () => {
    if (loading) return;
    loading = true;
    version = "";
    send.disabled = true;
    status.textContent = "正在找这段会话的提交…";
    try {
      const got = await subject<AppSubjectCommits>(commitsUrl(key));
      if (!panel.isConnected) return;
      version = got.version;
      branch.textContent = got.branch?.replace(/^refs\/heads\//, "") ?? "当前是分离头";
      commits.replaceChildren(tag("option", "", { value: "" }, "请选择一个提交"), ...got.commits.map(one =>
        tag("option", "", { value: one.sha }, `${one.sha.slice(0, 12)}  ${one.title}`)));
      status.textContent = got.commits.length ? "" : "这个仓库还没有可选的提交";
      send.disabled = !got.commits.length;
    } catch (error) { status.textContent = subjectError(error); }
    finally { loading = false; }
  };
  const send = button("开始评审", async () => {
    const sha = commits.value, want = requirements.value.trim(), files = paths.value.split(/\r?\n/).map(one => one.trim()).filter(Boolean);
    if (!version || !sha || !want) { status.textContent = "请选版，并填写要核对的要求。"; return; }
    const body: Omit<AppSubjectReview, "requestId"> = {
      op: "review", subjectKey: key, version, sha, requirements: [want],
      ...(files.length ? { paths: [...new Set(files)] } : {}), ...(base.value.trim() ? { baseSha: base.value.trim() } : {}),
    };
    status.textContent = "正在登记…";
    try {
      const requestId = await pendingId(key, body);
      let receipt: AppSubjectReceipt;
      try { receipt = await subject<AppSubjectReceipt>("/api/subject", { ...body, requestId }); }
      catch (error) {
        if (error instanceof ResponseError) throw error;
        receipt = await subject<AppSubjectReceipt>(`/api/subject-receipt?requestId=${encodeURIComponent(requestId)}`).catch(() => { throw error; });
      }
      status.textContent = "已登记评审";
      if (panel.isConnected) go(receipt.result.deliveryId);
    } catch (error) { status.textContent = subjectError(error); }
  }, { small: true });
  send.disabled = true;
  panel.append(tag("div", "lab-review-fields", {}, branch, labeled("选一个提交", commits), labeled("要核对什么", requirements), labeled("要看的文件", paths),
    labeled("比较基线（合并提交需填完整号）", base), tag("div", "lab-actions", {}, send, button("刷新提交", load, { small: true })), status));
  panel.ontoggle = () => { if (panel.open && !version) void load(); };
  return panel;
}

export function reviewResultPanel(version: () => string | undefined, go: (to: string) => void) {
  const root = tag("section", "lab-home"), body = tag("article", "lab-home-box");
  root.append(tag("header", "lab-home-head", {}, tag("h1", "", {}, "独立评审"), button("回待处理", async () => go(""), { small: true })), body);
  let last = "", generation = 0;
  return { root, side: tag("div"), open: () => false, show(_view: unknown, id: string) {
    const key = `${id}:${version() ?? ""}`;
    if (!id || key === last) return;
    last = key;
    const mine = ++generation;
    body.replaceChildren(note("正在读取评审…"));
    void subject<AppSubjectDetail>(detailUrl(id)).then(({ row }) => {
      if (mine !== generation) return;
      const result = row.result;
      const source = row.sourceKey;
      body.replaceChildren(tag("header", "", {}, tag("h2", "", {}, row.title),
        source ? button("看原会话", async () => go(`remote/${encodeURIComponent(source)}`), { small: true }) : null),
      tag("div", "lab-review-body", {},
        !result && row.summary ? note(row.summary) : null, row.uncertainReason ? note(row.uncertainReason) : null,
        result ? tag("section", "", {},
          tag("p", "", {}, "看的是 ", tag("code", "lab-code", {}, result.oid)),
          tag("p", "", {}, result.base ? "比较基线 " : "这是初始提交", result.base ? tag("code", "lab-code", {}, result.base) : null)) : null,
        result ? tag("section", "", {}, tag("h3", "ds-mono-label", {}, "你要核对的"), ...result.requirements.map(note)) : null,
        result ? tag("section", "", {}, tag("h3", "ds-mono-label", {}, "发现和依据"),
          ...result.findings.map(one => tag("p", "", {}, one.side === "base" ? "基线 " : null, tag("code", "lab-code", {}, `${one.path}:${one.line}`), " ", one.text)),
          result.findings.length ? null : note("所看材料里没有报告问题")) : null,
        result ? tag("section", "", {}, tag("h3", "ds-mono-label", {}, "还没验"), ...result.unchecked.map(note)) : null));
    }).catch(error => {
      if (mine === generation) body.replaceChildren(note(subjectError(error)), button("重新读取", async () => { last = ""; this.show(undefined, id); }, { small: true }));
    });
  } };
}
