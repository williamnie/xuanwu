/**
 * R3.1：玄武现状摘要。每个主回合开头给玄武看：几件等用户决定、几个在跑、最近发生了什么。
 *
 * - "等你决定""在跑"来自手机动态（projectAppFeed），和用户在手机上看到的是同一份数据。
 * - 自己在后台办的事来自 activeMatterWork：正在跑的回合、等批准的动作、排队的事项，卡片里看不到。
 * - "最近发生"来自账本（pi_brain_events），优先 notice / needs_owner。
 * - 标题里可能有第三方内容：逐条中和并截断，摘要头部写明它们只是数据。
 * - 总长不超过 2000 字，超了从最旧的"最近发生"开始删；出任何错都返回空字符串。
 */
import type { RunnerDatabase } from "../../db/database.ts";
import { projectAppFeed } from "../../app/feedProjection.ts";
import { readUserSchedule } from "../contact/userSchedule.ts";
import { localDateTime, neutralize } from "../inbox/triageContext.ts";
import { listBrainEvents } from "./brainLedger.ts";
import { bt } from "../../i18n/text.ts";
import { activeMatterWork } from "../matters/matterWork.ts";

export const WORLD_DIGEST_MAX_CHARS = 2000;
const CARD_LIMIT = 5;
const RECENT_LIMIT = 15;
const TITLE_MAX = 40;
const WORK_LABEL = {
  running: () => bt("b.pi.brain.worldDigest.running"), waiting_approval: () => bt("b.pi.brain.worldDigest.waiting_approval"), queued: () => bt("b.pi.brain.worldDigest.queued")
};

const clip = (text: string) => {
  const chars = Array.from(neutralize(text).replace(/\s+/g, " ").trim());
  return chars.length > TITLE_MAX ? `${chars.slice(0, TITLE_MAX).join("")}…` : chars.join("");
};

export function buildWorldDigest(db: RunnerDatabase, now = new Date()): string {
  try {
    const timeZone = readUserSchedule(db).timezone;
    const local = (iso: string) => localDateTime(iso, timeZone);
    const { page } = projectAppFeed(db, now);
    const cards = page.items.flatMap((item) => item.type === "card" ? [item.card] : [])
      .sort((a, b) => Date.parse(b.updated_at) - Date.parse(a.updated_at));
    const decide = cards.filter((card) => card.kind === "decide" && card.intent !== "todo");
    const todoCards = cards.filter((card) => card.intent === "todo");
    const todos = page.status.todos ?? 0;
    const running = cards.filter((card) => card.kind === "running");
    const work = activeMatterWork(db, now);
    const since = new Date(now.getTime() - 24 * 3600_000);
    const important = listBrainEvents(db, { sinceTime: since, importance: ["notice", "needs_owner"], limit: RECENT_LIMIT });
    const recent = important.length >= RECENT_LIMIT ? important
      : [...important, ...listBrainEvents(db, { sinceTime: since, importance: ["info"], limit: RECENT_LIMIT - important.length })]
        .sort((a, b) => b.id - a.id);
    if (page.status.waiting === 0 && page.status.running === 0 && todos === 0 && work.length === 0 && recent.length === 0) {
      return bt("b.pi.brain.worldDigest.1");
    }
    const head = [
      bt("b.pi.brain.worldDigest.2", { local: local(now.toISOString()) }),
      bt("b.pi.brain.worldDigest.3"),
      // 放在最前面：总长有上限，这几行不能被截掉。
      ...(work.length ? [bt("b.pi.brain.worldDigest.9", { count: work.length }),
        ...work.slice(0, CARD_LIMIT).map((item) => `- matter:${item.matter_id} ${WORK_LABEL[item.state]()} · ${clip(item.title)}${item.step ? ` · ${clip(item.step)}` : ""}`)] : []),
      bt("b.pi.brain.worldDigest.4", { waiting: page.status.waiting }),
      ...decide.slice(0, CARD_LIMIT).map((card) => `- card:${card.id} ${clip(card.label)} · ${clip(card.headline)}`),
      ...(todos ? [bt("b.pi.brain.worldDigest.8", { todos }), ...todoCards.slice(0, CARD_LIMIT).map((card) => `- card:${card.id} ${clip(card.headline)}`)] : []),
      bt("b.pi.brain.worldDigest.5", { running: page.status.running }),
      ...running.slice(0, CARD_LIMIT).map((card) => `- card:${card.id} ${clip(card.headline)}`)
    ];
    const lines = recent.map((event) => `- ${local(event.created_at).slice(11)} ${clip(event.title)}`);
    const render = () => [...head, bt("b.pi.brain.worldDigest.6", { RECENT_LIMIT }), ...(lines.length ? lines : [bt("b.pi.brain.worldDigest.7")])].join("\n");
    let text = render();
    while (text.length > WORLD_DIGEST_MAX_CHARS && lines.length > 0) { lines.pop(); text = render(); }
    return text.length > WORLD_DIGEST_MAX_CHARS ? text.slice(0, WORLD_DIGEST_MAX_CHARS) : text;
  } catch (error) {
    console.warn("[brain] world digest unavailable:", error instanceof Error ? error.message : error);
    return "";
  }
}
