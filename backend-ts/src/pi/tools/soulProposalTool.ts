import { Type } from "@earendil-works/pi-ai";
import type { ToolDefinition } from "@earendil-works/pi-coding-agent";
import type { RunnerDatabase } from "../../db/database.ts";
import { getPiSoul, savePiSoul, PiSoulRevisionConflictError } from "../../db/repositories/pi/soul.ts";
import { formatModelVisibleToolOutput } from "../../security/promptInjectionDefense.ts";
import { createPendingPiAction, type PiActionContext } from "../actions/actionEngine.ts";
import { assertSoulContent, SOUL_MAX_CHARS } from "../soul/soul.ts";
import { cleanString } from "../../util/values.ts";

const parameters = Type.Object({
  content: Type.String({ maxLength: SOUL_MAX_CHARS, description: "完整的新 Soul Markdown，保留仍适用的已有内容" }),
  reason: Type.String({ minLength: 1, maxLength: 300, description: "为什么修改，显示在待确认卡上" })
}, { additionalProperties: false });

export function createSoulProposalTools(db: RunnerDatabase, context: PiActionContext): ToolDefinition[] {
  const tool: ToolDefinition<typeof parameters> = {
    name: "soul_propose",
    label: "提议修改 Soul",
    description: "提议更新用户身份、偏好和做事方式。提交完整的新 Soul Markdown 和理由，生成待确认卡。每次都由用户批准后生效，用户修改过 Soul 后旧提议作废。卡片待确认时不要重复提议。",
    parameters,
    async execute(_id, params) {
      const content = assertSoulContent(params.content);
      const reason = cleanString(params.reason);
      if (!reason || reason.length > 300) throw new Error("reason 必须为 1–300 字");
      const details = await createPendingPiAction(db, context, {
        actionType: "soul.update",
        payload: { content, reason, expected_revision: getPiSoul(db).revision },
        rationale: `提议修改 Soul\n${reason}`
      });
      return { content: [{ type: "text", text: formatModelVisibleToolOutput(details, { source: "tool_output" }) }], details };
    }
  };
  return [tool as unknown as ToolDefinition];
}

export function executeSoulProposal(db: RunnerDatabase, payload: Record<string, unknown>) {
  try {
    const saved = savePiSoul(db, { content: payload.content, expected_revision: payload.expected_revision }, {
      actor: "pi_proposal", reason: cleanString(payload.reason), source: "soul.update"
    });
    return { revision: saved.revision, updated_by: saved.updated_by };
  } catch (error) {
    if (error instanceof PiSoulRevisionConflictError) throw new Error("Soul 已经被你改过，这次提议作废");
    throw error;
  }
}
