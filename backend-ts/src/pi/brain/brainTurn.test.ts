import { describe, expect, test } from "bun:test";
import { gatePiActionEnvelope } from "../actions/actionGate.ts";
import { normalizePiActionEnvelope } from "../actions/actionEnvelope.ts";
import { conversationAuthorization } from "../../http/pi/piConversationAuthorization.ts";
import { PI_RUNNER_CHAT_ACTIONS } from "../../http/pi/piRuntime.ts";
import { PI_RUNTIME_PROMPT_PROFILES } from "../runtime/runtimePromptProfile.ts";
import { backgroundAuthorization, BRAIN_BACKGROUND_SOURCE } from "./brainTurn.ts";
import { brainChatPromptSection } from "./brainPromptSection.ts";

// v0.4.0 M2.8：一个大脑。后台回合和对话回合同一套配置，只是玄武自己发起的动作要等主人点。
describe("一个大脑", () => {
  test("没有单独的 main 配置；管事规则写在对话和后台共用的系统提示词里", () => {
    expect(PI_RUNTIME_PROMPT_PROFILES as readonly string[]).not.toContain("main");
    const section = brainChatPromptSection("xuanwu-mobile");
    for (const tool of ["matter_close", "matter_redispatch", "matter_deliver", "draft_update", "draft_send_fact"]) expect(section).toContain(tool);
  });

  test("后台回合：授权范围和对话相同，但动作一律出卡片，只读照常执行", () => {
    const chat = conversationAuthorization(false, undefined, PI_RUNNER_CHAT_ACTIONS);
    const background = backgroundAuthorization(chat);
    const decide = (policy: typeof chat, action_type: string) => gatePiActionEnvelope(normalizePiActionEnvelope({
      action_type, payload: { command: "ls" }, source: BRAIN_BACKGROUND_SOURCE
    }), policy).decision;
    expect(background.allowedActions).toEqual(chat.allowedActions);
    expect(decide(background, "host.shell_exec")).toBe("ask");
    expect(decide(background, "issue.create")).toBe("ask");
    expect(decide(background, "issue.read")).toBe("execute");
  });
});
