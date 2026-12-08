import { bt } from "../../i18n/text.ts";
/**
 * 早晚报正文的写法（2026-11-29 用户确认）。v0.4.0 M2.8 起简报由唯一的大脑在后台回合里写（briefs.ts brainBriefWriter）。确定性兜底正文见 briefFormat.ts formatFacts。
 */
export function briefStructureRules(kind: string, assistantName = bt("b.pi.briefs.briefStructure.1")): string[] {
  const evening = kind === "evening";
  return [
    evening
      ? bt("b.pi.briefs.briefStructure.2")
      : bt("b.pi.briefs.briefStructure.3"),
    bt("b.pi.briefs.briefStructure.4"),
    evening
      ? bt("b.pi.briefs.briefStructure.5")
      : bt("b.pi.briefs.briefStructure.6"),
    bt(evening ? "b.pi.backstop.briefRule" : "b.pi.backstop.stalledRule"),
    bt("b.pi.briefs.briefStructure.7", { assistantName })
      + bt("b.pi.briefs.briefStructure.8", { assistantName }),
    bt("b.pi.briefs.briefStructure.9"),
    bt("b.pi.briefs.briefStructure.10", { assistantName }),
    bt("b.pi.briefs.briefStructure.14", { assistantName }),
    bt("b.pi.briefs.briefStructure.15"),
    bt("b.pi.briefs.briefStructure.16", { assistantName }),
    bt("b.pi.briefs.briefStructure.11"),
    bt("b.pi.briefs.briefStructure.12"),
    bt("b.pi.briefs.briefStructure.13"),
    "写给主人的简报正文统一使用第二人称「你」指代主人，不要在同事动态里直呼主人姓名；App 简报中不要输出 #9 这类内部指令序号。"
  ];
}
