import type { AppSessionMessage } from "../../../backend-ts/src/app/appSessionContract.ts";

// 原电脑尚未把本轮写入转录时，先展示已收到回执的消息。按编号去重，不能只比正文。
export function pendingText(
  message: Pick<AppSessionMessage, "message_id" | "status" | "turn_seq" | "text"> | undefined,
  turns: { message_id?: string }[],
) {
  if (
    !message?.text ||
    message.status === "failed" ||
    message.turn_seq ||
    turns.some((t) => t.message_id === message.message_id)
  )
    return "";
  return message.text;
}

export function submitOnEnter(e: Pick<KeyboardEvent, "key" | "keyCode" | "isComposing" | "repeat" | "shiftKey">) {
  return e.key === "Enter" && !e.isComposing && e.keyCode !== 229 && !e.shiftKey && !e.repeat;
}
