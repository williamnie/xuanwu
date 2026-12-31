import { type Api, type AssistantMessage, type AssistantMessageEvent, isContextOverflow, lazyStream, type Message, type Model, type SimpleStreamOptions } from "@earendil-works/pi-ai";
import type { AgentSession } from "@earendil-works/pi-coding-agent";

type Send = AgentSession["agent"]["streamFunction"];
/** 这一步要发的整份，压不下来就没有。模型有了回音才叫 sent。 */
export interface Fitted { messages: Message[]; sent(): void; answered(message: AssistantMessage): void }

export const REFUSED = "context_refused";
/** 不用重试、也不算模型的毛病：发出去也装不下。 */
export const refusedText = (why: string) => `${REFUSED}: ${why}`;

/** 本机没发，或者收紧后服务商还是说装不下。 */
export const tooLong = (problem: string) => problem.startsWith(REFUSED) || isContextOverflow({ stopReason: "error", errorMessage: problem } as AssistantMessage);

/**
 * 发给模型前的最后一道。前面的扩展出错、漏算都到不了这里以后：重新拼一份、量过、放得下才发。
 * 服务商说装不下，而且一个字都没回，就按更小的上限重拼，再试一次；模型还没回话，不会有动作重做。
 */
export function guarded(inner: Send, fit: (given: readonly Message[], options: SimpleStreamOptions | undefined, tighter: boolean) => Fitted): Send {
  return (model, context, options) => {
    async function* run(): AsyncGenerator<AssistantMessageEvent> {
      for (const tighter of [false, true]) {
        const fitted = fit(context.messages, options, tighter);
        options?.signal?.throwIfAborted();
        // 真有字或者叫了工具才算开口，之前的先攒着。开过口的不重来，免得说两遍。
        let waiting: AssistantMessageEvent[] | undefined = [], again = false;
        for await (const event of await inner(model, { ...context, messages: fitted.messages } as typeof context, options)) {
          if (event.type === "error" || event.type === "done") {
            const message = event.type === "done" ? event.message : event.error;
            if (waiting && overflowed(message, model)) {
              if (tighter) throw new Error(refusedText("缩小后服务商还是说装不下"));
              again = true;
              break;
            }
            fitted.answered(message);
          } else if (waiting && !("delta" in event && event.delta) && event.type !== "toolcall_start") { waiting.push(event); continue; }
          // 模型有了回音才算真看过。断线、装不下的，信还是没看。
          if (waiting) { if (event.type !== "error") fitted.sent(); yield* waiting; waiting = undefined; }
          yield event;
        }
        if (!again) return;
      }
    }
    return lazyStream(model, async () => run(), undefined, options?.signal);
  };
}

const overflowed = (message: AssistantMessage, model: Model<Api>) =>
  message.stopReason === "error" ? isContextOverflow(message) : message.stopReason === "length" && isContextOverflow(message, model.contextWindow);
