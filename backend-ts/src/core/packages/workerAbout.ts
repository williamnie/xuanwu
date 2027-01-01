import { Type } from "typebox";

// 派活工具怎么介绍自己。正式环境和封闭回放用同一份，回放里看到的能力才和真的一样。
export const RESEARCH = "派一个子 agent 上网查资料：新闻、天气、价格、攻略、官方要求，凡是要看网上现在怎么说的都用它，别凭记忆答。它看不到你的对话，不能登录网站，也不能对外动手。一般十几秒到一分钟，结果另外来信。";
export const CODE = "项目修改、合并和发布都交给代码 AI，一次派完，自动进看板。简述目标、必要背景和验收标准，保留指定版本、环境和明确限制。让它自行实现、测试、排障和复测，不写操作清单。主人正改同一项目时先提醒。等回信后核对结果";
export const CODE_LOOK = "只读调查项目。";
// 接着原任务做要有交付记录才行。没接交付的地方不提，也不给这个参数。
export const CODE_MORE = "，补充用 continue。", CODE_LOOK_MORE = "补验原任务用 continue，独立评审不填。";

/** 交代单以外要填的。coders 是这时候能派的代码 AI，more 是能不能接着原任务做。 */
export function codeParams(mode: "change" | "look", coders: () => string[], more = true) {
  const shared = {
    project: Type.Optional(Type.String({ description: `主人的哪个项目，写眼前情况里的项目名；那里没有的写目录，例如 ~/代码/网站，不知道在哪就先用 look_sessions 或者找文件${more ? "。写了 continue 可以不写" : ""}`, maxLength: 1000 })),
    agent: Type.Optional(Type.String({ description: `派给谁：${coders().join("、") || "看眼前情况里那台装了哪些"}。${mode === "look" ? "验收 issue 派复查时优先选另一家，其他时候" : ""}主人点了名（话里写着 @谁 也是点名）才写，没点名就不写` })),
    model: Type.Optional(Type.String({ description: "主人说了这一次用哪个模型才写，照他说的写", maxLength: 100 })),
    effort: Type.Optional(Type.String({ description: "主人说了这一次想多深才写，例如 high", maxLength: 20 })),
    speed: Type.Optional(Type.Unsafe<"fast" | "standard">({ type: "string", enum: ["fast", "standard"], description: "主人说了这一次要快、用 fast，或者说了用回标准，才写。只有 Codex 有，fast 更费额度" })),
  };
  if (mode === "look") return Type.Object(shared);
  return Type.Object({ ...shared,
    then: Type.Optional(Type.Unsafe<"none" | "push" | "deploy">({ type: "string", enum: ["none", "push", "deploy"], description: "按请求选择权限。默认 none 只做本地，push 可推送或提合并请求，deploy 可合并或上线（含自动部署）。" })),
    shipOnly: Type.Optional(Type.Boolean({ description: "只推送或部署已有版本、不改代码时填 true" })),
    ...(more ? { continue: Type.Optional(Type.String({ description: "接着原任务做，填原编号，如 J3" })) } : {}) });
}
