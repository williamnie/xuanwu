/** 一种做法实际属于哪一类动作。同一件事模型会起不同的名字，统计和比较都看类别。 */
export type ActionFamily = "deploy_prod" | "deploy_dev" | "review" | "fix" | "reply" | "none" | "other";

/** 「不部署」「先别上线」不算部署。 */
const NEGATED = /(?:不要?|别|勿|无需|不用|暂不|先不|未)\s*(?:直接|自行|执行|进行|做)?\s*(?:合并|部署|上线|发布|上\s*dev)(?:\s*(?:或|和|、|及|并)\s*(?:合并|部署|上线|发布))*/gi;
const FAMILIES: Array<[ActionFamily, RegExp]> = [
  ["none", /^(?:不处理|不用管|忽略)/],
  ["deploy_prod", /(?:部署|发布|推|上|更新)(?:到|至)?\s*(?:正式|生产|线上|prod)|上线|发布|release|production/i],
  ["deploy_dev", /部署|deploy|(?:上|更新到?|合并?到)\s*dev/i],
  ["review", /审查|检查|核对|review/i],
  ["fix", /修复|修改|排查|解决/],
  ["reply", /回复|确认收到|答复/]
];

export function actionFamily(text: string): ActionFamily {
  const plain = text.replace(NEGATED, " ");
  return FAMILIES.find(([, pattern]) => pattern.test(plain))?.[0] ?? "other";
}
