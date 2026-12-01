import { recordValue } from "./feishuShared.ts";
import { redactSensitiveText } from "../../util/redact.ts";
import { cleanString } from "../../util/values.ts";
import { bt } from "../../i18n/text.ts";

type FeishuProjectSelectionProject = { id: string; name?: string };
export type FeishuProjectSelectionAction = {
  action_id: string;
  chat_id: string;
  message_id: string;
  project_id: string;
  selection_id: string;
  user_id: string;
  user_open_id: string;
};
type FeishuProjectSelectionCardInput = {
  candidates: FeishuProjectSelectionProject[];
  originalPrompt: string;
  selectionId: string;
};

const ACTION_ID = "feishu_project_select";
const ABSOLUTE_PATH_PATTERN = /(?:\/(?:Users|home|private|var|tmp)\/[^\s"'`,;)]*)/g;
const MAX_PROMPT_PREVIEW_LENGTH = 80;

export function buildFeishuProjectSelectionCard(input: FeishuProjectSelectionCardInput): Record<string, unknown> {
  const buttons = input.candidates.slice(0, 8).map(projectButton(input.selectionId)).filter((item) => item !== null);
  return {
    config: { wide_screen_mode: true },
    elements: [
      markdown(bt("b.integrations.feishu.feishuProjectSelection.1", { promptPreview: promptPreview(input.originalPrompt) })),
      {
        tag: "action",
        actions: buttons
      },
      markdown(bt("b.integrations.feishu.feishuProjectSelection.2"))
    ],
    header: {
      template: "blue",
      title: { tag: "plain_text", content: bt("b.integrations.feishu.feishuProjectSelection.3") }
    }
  };
}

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

function projectButton(selectionId: string): (project: FeishuProjectSelectionProject) => Record<string, unknown> | null {
  return (project) => {
    const id = cleanString(project.id);
    if (id === "") return null;
    return {
      tag: "button",
      text: { tag: "plain_text", content: projectLabel(project) },
      type: "primary",
      value: { action: ACTION_ID, project_id: id, selection_id: cleanString(selectionId) }
    };
  };
}

function markdown(content: string): Record<string, unknown> {
  return { tag: "markdown", content };
}

function projectLabel(project: FeishuProjectSelectionProject): string {
  const id = cleanString(project.id);
  const name = cleanString(project.name);
  return name === "" || name === id ? id : bt("b.integrations.feishu.feishuProjectSelection.4", { name, id });
}

function promptPreview(value: string): string {
  const safe = redactSensitiveText(cleanString(value))
    .replace(ABSOLUTE_PATH_PATTERN, "[redacted-path]")
    .replace(/\s+/g, " ");
  return safe.length > MAX_PROMPT_PREVIEW_LENGTH
    ? `${safe.slice(0, MAX_PROMPT_PREVIEW_LENGTH - 1)}…`
    : safe;
}
