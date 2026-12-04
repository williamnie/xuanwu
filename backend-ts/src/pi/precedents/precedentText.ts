/** 和 triageContext 的 neutralize 同一规则；单独放一份，避免和它互相引用。 */
export function neutralizeSource(text: string): string {
  return text.replace(/xuanwu-/gi, "xuanwu_");
}
