import { recordValue } from "./feishuShared.ts";
import { cleanString } from "../../util/values.ts";

export type FeishuProjectSelectionAction = {
  action_id: string;
  chat_id: string;
  message_id: string;
  project_id: string;
  selection_id: string;
  user_id: string;
  user_open_id: string;
};

const ACTION_ID = "feishu_project_select";
const ABSOLUTE_PATH_PATTERN = /(?:\/(?:Users|home|private|var|tmp)\/[^\s"'`,;)]*)/g;

export function normalizeFeishuProjectSelectionAction(raw: unknown): FeishuProjectSelectionAction | null {
  const root = recordValue(raw);
  const nested = recordValue(root.event);
  const event = Object.keys(nested).length > 0 ? nested : root;
  const eventType = cleanString(recordValue(root.header).event_type || root.event_type);
  if (eventType !== "card.action.trigger") return null;
  const action = recordValue(event.action);
  const value = selectedValue(action);
  if (cleanString(value.action) !== ACTION_ID) return null;
  const context = recordValue(event.context);
  const operator = recordValue(event.operator);
  const operatorID = Object.keys(recordValue(operator.operator_id)).length > 0
    ? recordValue(operator.operator_id)
    : operator;
  const selectionID = cleanString(value.selection_id);
  const projectID = cleanString(value.project_id);
  if (selectionID === "" || projectID === "") return null;
  return {
    action_id: cleanString(recordValue(root.header).event_id || root.event_id),
    chat_id: cleanString(context.open_chat_id || context.chat_id),
    message_id: cleanString(context.open_message_id || context.message_id),
    project_id: projectID,
    selection_id: selectionID,
    user_id: cleanString(operatorID.user_id || operatorID.userId),
    user_open_id: cleanString(operatorID.open_id || operatorID.openId)
  };
}

function selectedValue(action: Record<string, unknown>): Record<string, unknown> {
  const selected = recordValue(action.option || action.selected_option);
  const optionValue = recordValue(selected.value);
  return { ...recordValue(action.value), ...optionValue };
}

function markdown(content: string): Record<string, unknown> {
  return { tag: "markdown", content };
}
