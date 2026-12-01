import { Type } from "typebox";
import type { ToolDefinition } from "@earendil-works/pi-coding-agent";
import type { RunnerDatabase } from "../../db/database.ts";
import { getPiSoul, savePiSoul, PiSoulRevisionConflictError } from "../../db/repositories/pi/soul.ts";
import { formatModelVisibleToolOutput } from "../../security/promptInjectionDefense.ts";
import { createPendingPiAction, type PiActionContext } from "../actions/actionEngine.ts";
import { assertSoulContent, SOUL_MAX_CHARS } from "../soul/soul.ts";
import { cleanString } from "../../util/values.ts";
import { bt } from "../../i18n/text.ts";

const parameters = () => (Type.Object({
  content: Type.String({ maxLength: SOUL_MAX_CHARS, description: bt("b.pi.tools.soulProposalTool.1") }),
  reason: Type.String({ minLength: 1, maxLength: 300, description: bt("b.pi.tools.soulProposalTool.2") })
}, { additionalProperties: false }));

export function createSoulProposalTools(db: RunnerDatabase, context: PiActionContext): ToolDefinition[] {
  const tool: ToolDefinition<ReturnType<typeof parameters>> = {
    name: "soul_propose",
    label: bt("b.pi.tools.soulProposalTool.3"),
    description: bt("b.pi.tools.soulProposalTool.4"),
    parameters: parameters(),
    async execute(_id, params) {
      const content = assertSoulContent(params.content);
      const reason = cleanString(params.reason);
      if (!reason || reason.length > 300) throw new Error(bt("b.pi.tools.soulProposalTool.5"));
      const details = await createPendingPiAction(db, context, {
        actionType: "soul.update",
        payload: { content, reason, expected_revision: getPiSoul(db).revision },
        rationale: bt("b.pi.tools.soulProposalTool.6", { reason })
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
    if (error instanceof PiSoulRevisionConflictError) throw new Error(bt("b.pi.tools.soulProposalTool.7"));
    throw error;
  }
}
