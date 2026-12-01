/**
 * R7：早晚报的正文由主动回合写（proactiveTurn.ts）。拿不到合格输出时退回原来的无工具写手，
 * 再不行由 createBrief 退回事实清单；bodyCoversFacts 的校验不变。
 */
import type { RunnerDatabase } from "../../db/database.ts";
import type { BriefWriter } from "../briefs/briefs.ts";
import { readContactSettings } from "../contact/contactSettings.ts";
import { recordBrainEvent } from "./brainLedger.ts";
import { buildProactivePrompt, defaultProactiveDecide, type ProactiveDecide } from "./proactiveTurn.ts";
import { bt } from "../../i18n/text.ts";

/** 主动回合版本的写手。拿不到合格输出时抛错。 */
export function proactiveBriefWriter(db: RunnerDatabase, decide: ProactiveDecide = defaultProactiveDecide): BriefWriter {
  return async ({ facts, factsText }) => {
    const output = await decide(db, buildProactivePrompt(db, { kind: "brief", brief_kind: facts.kind, facts_text: factsText }));
    recordBrainEvent(db, {
      origin: "proactive", kind: "brief_turn", title: bt("b.pi.brain.proactiveBriefWriter.5", { value: facts.kind === "evening" ? bt("b.pi.brain.proactiveBriefWriter.1") : bt("b.pi.brain.proactiveBriefWriter.2"), value2: output?.speak ? bt("b.pi.brain.proactiveBriefWriter.3") : bt("b.pi.brain.proactiveBriefWriter.4") }),
      detail: { trigger: "brief", brief_kind: facts.kind, ok: Boolean(output?.speak), reason: output?.reason ?? "" }
    });
    if (!output?.speak) throw new Error("proactive brief turn returned no text");
    return output.text;
  };
}

/** 定时简报用的写手：主动回合开着时先用它，失败退回 fallback。 */
export function scheduledBriefWriter(db: RunnerDatabase, fallback: BriefWriter): BriefWriter {
  if (!readContactSettings(db).proactive.enabled) return fallback;
  const proactive = proactiveBriefWriter(db);
  return async (input) => {
    try { return await proactive(input); } catch { return await fallback(input); }
  };
}
