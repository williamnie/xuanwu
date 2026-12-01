import { bt } from "../../i18n/text.ts";
export function projectSelectionCallbackAcceptedBody(): Record<string, unknown> {
  return {
    toast: {
      content: bt("b.integrations.feishu.feishuCardCallbackResponse.1"),
      type: "info"
    }
  };
}
