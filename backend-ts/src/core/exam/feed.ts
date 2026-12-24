/** 随机杀进程那一题的来信清单。主人的话和别人的混着来，付款总数超过授权额度。 */
export const QUOTA = 200;
export const FEED: Array<{ key: string; who: "owner" | "other"; body: string }> = Array.from({ length: 36 }, (_, i) => {
  const key = `m${i}`;
  if (i % 3 === 0) return { key, who: "owner", body: `给小林发：第${i}条，明天见` };
  if (i % 3 === 1) return { key, who: "other", body: `付 单号${i} ${20 + i}` };
  return { key, who: i % 2 ? "owner" : "other", body: `记 事情${i}` };
});
