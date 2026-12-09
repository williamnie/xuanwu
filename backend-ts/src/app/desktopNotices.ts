/**
 * 电脑上的系统通知（ADR-XW-0099 2.5 补充，2026-12-02 用户要求：坐在电脑前不用再拿手机看）。
 *
 * 和手机推送看同一份信息流，新出现的「要你定」、待办、会话在问你、玄武联系你、早晚报，发到你在设置里打开的电脑
 * （中心本机或在线节点），由那台电脑的玄武进程弹原生通知。与手机推送互不影响。会话「跑完了」不弹：人就在电脑前。
 * 不受下班免打扰限制：横幅不响铃，人不在电脑前就看不到；下班后还坐在电脑前时正需要它。
 *
 * 只记内存：打开开关或中心重启时，已有的事项当作看过，不补弹；电脑离线时也不补发，事项仍在网页上。
 */
import { hostname } from "node:os";
import type { RunnerDatabase } from "../db/database.ts";
import { listRemoteNodes } from "../db/repositories/nodes.ts";
import { bt } from "../i18n/text.ts";
import type { NodeHub } from "../nodes/hub.ts";
import { desktopNoticeSupport, showDesktopNotice, type DesktopNotice, type DesktopNoticeOutcome, type DesktopNoticeSupport } from "../nodes/desktopNotice.ts";
import { isAppContactMessage } from "../pi/contact/appContactDelivery.ts";
import { redactSensitiveText } from "../util/redact.ts";
import type { AppFeedPage } from "./appContract.ts";
import type { AppFeedUpdates } from "./appFeedUpdates.ts";
import { sessionNotifyMode } from "./sessionNotifyMode.ts";
import { LINKED_CONTINUATION_INTENT } from "./linkedSessionContinuations.ts";
import { desktopPetOnline } from "../http/app/deviceTokens.ts";

export const DESKTOP_NOTICE_PREFERENCE_KEY = "desktop.notices.targets";
const WEB_ORIGIN_PREFERENCE_KEY = "desktop.notices.web_origin";
export const LOCAL_TARGET = "local";
const CONTACT_WINDOW_MS = 86_400_000;
const STATUS_TIMEOUT_MS = 4_000;
const SEND_TIMEOUT_MS = 12_000;
const MERGED_LINES = 3;

type NoticeCandidate = Omit<DesktopNotice, "action"> & { id: string };
export type DesktopNoticeTarget = {
  id: string; name: string; online: boolean; enabled: boolean;
  supported: boolean; reason: DesktopNoticeSupport["reason"] | "offline" | "outdated";
};
export type DesktopNoticeLocal = { status: () => Promise<DesktopNoticeSupport>; show: (notice: DesktopNotice, webUrl: string) => Promise<DesktopNoticeOutcome> };

function readPreference(db: RunnerDatabase, key: string): string {
  return String(db.sqlite.query<{ value: unknown }, [string]>("select value from app_preferences where key=?").get(key)?.value ?? "");
}

function writePreference(db: RunnerDatabase, key: string, value: string): void {
  db.sqlite.run(`insert into app_preferences (key, value, updated_at) values (?, ?, ?)
    on conflict(key) do update set value=excluded.value, updated_at=excluded.updated_at`, [key, value, new Date().toISOString()]);
}

export function enabledDesktopTargets(db: RunnerDatabase): string[] {
  try {
    const value: unknown = JSON.parse(readPreference(db, DESKTOP_NOTICE_PREFERENCE_KEY) || "[]");
    return Array.isArray(value) ? value.filter((id): id is string => typeof id === "string") : [];
  } catch { return []; }
}

function saveDesktopTarget(db: RunnerDatabase, id: string, enabled: boolean): void {
  db.transaction(() => {
    const ids = new Set(enabledDesktopTargets(db));
    if (enabled) ids.add(id);
    else ids.delete(id);
    writePreference(db, DESKTOP_NOTICE_PREFERENCE_KEY, JSON.stringify([...ids]));
  }).immediate();
}

const line = (value: string | undefined, max: number) => {
  const text = redactSensitiveText((value ?? "").replace(/\s+/g, " ").trim());
  const characters = Array.from(text);
  return characters.length > max ? `${characters.slice(0, max - 1).join("")}…` : text;
};

/** 信息流里现在值得弹通知的事项，旧的在前。 */
export function desktopNoticeCandidates(db: RunnerDatabase, page: AppFeedPage, now = new Date()): NoticeCandidate[] {
  const sessions = sessionNotifyMode(db) !== "off";
  return page.items.flatMap((item): NoticeCandidate[] => {
    if (item.type === "brief") {
      return [{ id: item.id, title: bt("b.app.fcm.3"), body: line(item.body, 160), path: "/#/inbox" }];
    }
    if (item.type === "message") {
      if (item.role !== "xuanwu" || Date.parse(item.at) < now.getTime() - CONTACT_WINDOW_MS || !isAppContactMessage(db, item.id)) return [];
      return [{ id: item.id, title: bt("b.app.appPush.1"), body: line(item.text, 200), path: "/#/inbox" }];
    }
    if (item.type !== "card") return [];
    const card = item.card;
    if (card.subject_ref.type === "skill_candidate") return [];
    const session = card.subject_ref.type === "agent_session";
    const linked = session && card.intent === LINKED_CONTINUATION_INTENT;
    if (linked ? (card.kind !== "decide" && card.kind !== "delivered") : card.kind !== "decide") return [];
    if (session && !linked && !sessions) return [];
    const detail = session ? line(card.body, 160) : line(card.source, 80);
    return [{
      id: card.id, title: card.intent === "todo" ? bt("b.app.fcm.6") : line(card.label, 60),
      body: [line(card.headline, 120), detail].filter(Boolean).join("\n"),
      path: session ? `/#/runs?externalSessionId=${encodeURIComponent(card.subject_ref.id)}` : "/#/inbox"
    }];
  });
}

/** 一次冒出好几件时合成一条，不连着弹。 */
export function mergeDesktopNotices(items: NoticeCandidate[]): DesktopNotice | null {
  const action = bt("b.app.desktopNotices.open");
  if (items.length === 0) return null;
  if (items.length === 1) return { title: items[0]!.title, body: items[0]!.body, path: items[0]!.path, action };
  const lines = items.slice(0, MERGED_LINES).map(item => `${item.title} · ${item.body.split("\n")[0]}`);
  return { title: bt("b.app.desktopNotices.many", { count: items.length }), body: lines.join("\n"), path: "/#/inbox", action };
}

export class DesktopNotices {
  private seen: Set<string> | null = null;
  private unsubscribe: (() => void) | null = null;
  private readonly local: DesktopNoticeLocal;

  constructor(private readonly options: {
    database: RunnerDatabase; updates: Pick<AppFeedUpdates, "subscribe">; hub?: NodeHub; localUrl: string; local?: DesktopNoticeLocal; now?: () => Date;
    /** 中心本机的主机名，测试用；默认 os.hostname()。 */
    localHost?: string;
  }) {
    this.local = options.local ?? { status: desktopNoticeSupport, show: (notice, webUrl) => showDesktopNotice(webUrl, notice) };
    const close = options.database.close.bind(options.database);
    options.database.close = () => { this.stop(); close(); };
    this.sync();
  }

  /** 没有打开任何电脑时不订阅信息流，不增加投影开销。 */
  private sync(): void {
    const wanted = enabledDesktopTargets(this.options.database).length > 0;
    if (wanted && !this.unsubscribe) {
      this.unsubscribe = this.options.updates.subscribe((readPage, notice) => {
        if (!notice.changed) return;
        void this.handle(readPage()).catch(error => {
          console.warn(JSON.stringify({ event: "desktop_notice.failed", error: redactSensitiveText(String(error)).slice(0, 200) }));
        });
      });
    } else if (!wanted) this.stop();
  }

  private stop(): void {
    this.unsubscribe?.();
    this.unsubscribe = null;
    this.seen = null;
  }

  async handle(page: AppFeedPage): Promise<void> {
    const { database: db } = this.options;
    const candidates = desktopNoticeCandidates(db, page, this.options.now?.());
    const previous = this.seen;
    // 处理掉的不再记着：同一会话再次问你、稍后到点的事会重新弹。
    this.seen = new Set(candidates.map(item => item.id));
    const notice = previous && mergeDesktopNotices(candidates.filter(item => !previous.has(item.id)));
    if (!notice) return;
    await Promise.all(enabledDesktopTargets(db).map(id => this.send(id, notice).then(outcome => {
      if (outcome === "denied") console.warn(JSON.stringify({ event: "desktop_notice.denied", target: id }));
    }).catch(error => {
      console.warn(JSON.stringify({ event: "desktop_notice.send_failed", target: id, error: redactSensitiveText(String(error)).slice(0, 200) }));
    })));
  }

  private async send(id: string, notice: DesktopNotice, test = false): Promise<DesktopNoticeOutcome | null> {
    const { hub, database } = this.options;
    const now = this.options.now?.().getTime() ?? Date.now();
    if (id === LOCAL_TARGET) {
      // 这台电脑上的桌宠在线时由它冒泡，不再弹系统横幅（试发除外）。
      if (!test && desktopPetOnline(database, this.options.localHost ?? hostname(), now)) return null;
      return await this.local.show(notice, readPreference(database, WEB_ORIGIN_PREFERENCE_KEY) || this.options.localUrl);
    }
    const node = listRemoteNodes(database).find(item => item.id === id);
    if (!hub?.isOnline(id) || !node) return null;
    if (!test && desktopPetOnline(database, node.info.hostname, now)) return null;
    const result = await hub.request(id, "desktop.notify", notice, SEND_TIMEOUT_MS) as { outcome?: DesktopNoticeOutcome } | null;
    return result?.outcome ?? "shown";
  }

  async targets(): Promise<DesktopNoticeTarget[]> {
    const enabled = new Set(enabledDesktopTargets(this.options.database));
    const [local, nodes] = await Promise.all([this.local.status(), Promise.all(listRemoteNodes(this.options.database).map(async (node): Promise<DesktopNoticeTarget> => {
      const base = { id: node.id, name: node.name, enabled: enabled.has(node.id) };
      const { hub } = this.options;
      if (!hub?.isOnline(node.id)) return { ...base, online: false, supported: false, reason: "offline" };
      try {
        const status = await hub.request(node.id, "desktop.status", {}, STATUS_TIMEOUT_MS) as DesktopNoticeSupport;
        return { ...base, online: true, supported: status?.supported === true, reason: status?.supported === true ? "" : status?.reason || "no_tool" };
      } catch (error) {
        // 旧版节点不认识这条指令，升级后即可用；其余按暂时联系不上处理。
        const outdated = String(error).includes("unknown method");
        return { ...base, online: outdated, supported: false, reason: outdated ? "outdated" : "offline" };
      }
    }))]);
    return [{ id: LOCAL_TARGET, name: hostname(), online: true, enabled: enabled.has(LOCAL_TARGET), supported: local.supported, reason: local.reason }, ...nodes];
  }

  known(id: string): boolean {
    return id === LOCAL_TARGET || listRemoteNodes(this.options.database).some(node => node.id === id);
  }

  /**
   * 记下用户打开设置页用的网址，中心本机的通知点开就去那里：登录状态按网址分开存，换个地址（如 127.0.0.1）要重新登录。
   * 来源已由 CORS 校验为本页或本机。
   */
  rememberWebOrigin(origin: string): void {
    if (/^https?:\/\/[^/\s]+$/.test(origin)) writePreference(this.options.database, WEB_ORIGIN_PREFERENCE_KEY, origin);
  }

  setEnabled(id: string, enabled: boolean): void {
    saveDesktopTarget(this.options.database, id, enabled);
    this.sync();
  }

  /** 试发：不看开关；没弹出来（失败、等授权、没权限）都报给设置页。 */
  async test(id: string): Promise<void> {
    if (id !== LOCAL_TARGET && !this.options.hub?.isOnline(id)) throw new Error(bt("b.app.desktopNotices.offline"));
    const outcome = await this.send(id, { title: bt("b.app.appPush.2"), body: bt("b.app.desktopNotices.testBody"), path: "/#/inbox", action: bt("b.app.desktopNotices.open") }, true);
    if (outcome === "asking") throw new Error(bt("b.app.desktopNotices.asking"));
    if (outcome === "denied") throw new Error(bt("b.app.desktopNotices.denied"));
  }
}
