import { describe, expect, test } from "bun:test";
import { normalizeFeishuProjectSelectionAction } from "./feishuProjectSelection.ts";

describe("Feishu project selection card", () => {

  test("normalizes Feishu card action callback values without leaking raw payload", () => {
    const action = normalizeFeishuProjectSelectionAction({
      event: {
        action: {
          value: { action: "feishu_project_select", project_id: "demo", selection_id: "fps_card_1" }
        },
        context: { open_chat_id: "oc_group", open_message_id: "om_card_1" },
        operator: { operator_id: { open_id: "ou_open_1", user_id: "ou_user_1" } }
      },
      header: { event_id: "evt_1", event_type: "card.action.trigger" },
      schema: "2.0"
    });

    expect(action).toEqual({
      action_id: "evt_1",
      chat_id: "oc_group",
      message_id: "om_card_1",
      project_id: "demo",
      selection_id: "fps_card_1",
      user_id: "ou_user_1",
      user_open_id: "ou_open_1"
    });
  });

  test("normalizes the flattened v2 payload emitted by the Feishu SDK dispatcher", () => {
    const action = normalizeFeishuProjectSelectionAction({
      action: {
        value: { action: "feishu_project_select", project_id: "demo", selection_id: "fps_flat_1" }
      },
      context: { open_chat_id: "oc_group", open_message_id: "om_card_flat" },
      event_id: "evt_flat_1",
      event_type: "card.action.trigger",
      operator: { operator_id: { open_id: "ou_open_flat", user_id: "ou_user_flat" } },
      schema: "2.0"
    });

    expect(action).toEqual({
      action_id: "evt_flat_1",
      chat_id: "oc_group",
      message_id: "om_card_flat",
      project_id: "demo",
      selection_id: "fps_flat_1",
      user_id: "ou_user_flat",
      user_open_id: "ou_open_flat"
    });
  });
});
