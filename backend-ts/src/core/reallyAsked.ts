import type { ReallyAsked } from "./gate.ts";
import { type BrainSource, brainOfTask } from "./model.ts";
import { stamp } from "./clock.ts";

const RULE = `你只做一件事：看一句话是不是真的在要求做某个动作，时间也对得上。
在问、在转述别人、说以后或者等什么成立了再做、或者根本没提到这个动作，都不算。隔了好久才收到、现在不一定还要的，也不算。说法很短也行，只要接着前面几句看，确实是在要这个。
“先定好的”动作：那句话说好了什么时候或什么条件下做，就算对得上。
只回一个字：是，或者否。`;

/** 动手前核对那句话。另开一次模型调用，只给它看那句话（带前后几句）和将要做的动作，看不到文件、网页这些别的材料。 */
export function reallyAskedBy(source: BrainSource): ReallyAsked {
  return async ({ said, before, action, at }) => {
    const brain = brainOfTask(source);
    const text = `前面几句：\n${before || "（没有）"}\n\n要核对的那句：\n${said}\n\n现在 ${stamp(at)}，将要做的动作：\n${action}`;
    const message = await brain.runtime.completeSimple(brain.model, { systemPrompt: RULE, messages: [{ role: "user", content: text, timestamp: Date.now() }] } as never, { reasoning: brain.thinking });
    if (message.stopReason !== "stop") throw new Error(message.errorMessage || "没答上来");
    return message.content.filter(part => part.type === "text").map(part => part.text).join("").trim().startsWith("是");
  };
}
