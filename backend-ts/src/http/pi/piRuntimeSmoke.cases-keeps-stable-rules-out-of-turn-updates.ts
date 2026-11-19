import { expect, test } from "bun:test";
import { savePiSoul } from "../../db/repositories/pi.ts";
import { createPiRuntimeSession } from "./piRuntime.ts";
import { writeFauxModelsConfig } from "../../testing/fauxPi.ts";
import type { TestFixture } from "./piRuntimeSmoke.testFixture.ts";

/** 对话提示词固定规则里的一段，用来认出固定规则被重发。 */
const STABLE_RULE_MARKER = "Everyday tool rules:";

type SystemMessage = { role: "system"; content?: unknown; sections?: Record<string, string | null> };

/**
 * SDK 每回合把系统提示词按 section 与会话里已有的对比，变了的 section 整段作为一条 system
 * 消息追加进会话，并且每次请求都会发给模型。对话提示词里有每回合都变的内容（时间、现状摘要、
 * IM 上下文），如果它们和固定规则在同一个 section 里，每回合都会把整份规则再追加一遍。
 */
export function registerKeepsStableRulesOutOfTurnUpdatesCases(testScope: TestFixture) {
  const { openFixtureDatabase, SMOKE_PROVIDER } = testScope;
  const agentRecord = () => ({ ...testScope.agentRecord(), credential_source: "stored" as const });
  const projectRecord = (id: string) => ({ ...testScope.projectRecord(id), pi_managed: 0,
    execution_policy: { contract: "xw.execution-policy.v1" as const, access: "provider-native-development" as const, approval: "unattended" as const },
    execution_policy_json: "", execution_policy_source: "legacy", execution_policy_warnings: [] });
  test("chat turns re-send only the per-turn context, not the stable rules", async () => {
    const database = await openFixtureDatabase();
    writeFauxModelsConfig(database, SMOKE_PROVIDER);
    savePiSoul(database, { content: "## 它是谁\n- 名字：阿青\n", expected_revision: 0 }, { actor: "runtime-smoke" });
    let sessionFile: string | undefined;
    let systemMessages: SystemMessage[] = [];
    for (const marker of ["TURN_ONE_CONTEXT", "TURN_TWO_CONTEXT", "TURN_THREE_CONTEXT"]) {
      const runtime = await createPiRuntimeSession(database, {
        agent: agentRecord(),
        channelContext: marker,
        conversationID: "stable-rules-conversation",
        promptProfile: "chat",
        project: projectRecord("demo"),
        sessionFile
      });
      try {
        await runtime.session.prompt(`hello ${marker}`, { expandPromptTemplates: false, source: "rpc" });
        sessionFile = runtime.session.sessionFile;
        systemMessages = runtime.session.state.messages
          .filter((message) => message.role === "system") as SystemMessage[];
        expect(runtime.session.systemPrompt).toContain(marker);
        expect(runtime.session.systemPrompt).toContain(STABLE_RULE_MARKER);
      } finally {
        runtime.dispose();
      }
    }
    const texts = systemMessages.map((message) => Object.values(message.sections ?? {})
      .filter((value): value is string => typeof value === "string").join("\n"));
    expect(texts.length).toBe(3);
    // 固定规则只在第一条 system 消息里出现一次。
    expect(texts.filter((text) => text.includes(STABLE_RULE_MARKER))).toHaveLength(1);
    for (const update of systemMessages.slice(1)) {
      expect(Object.keys(update.sections ?? {})).not.toContain("preamble");
    }
    expect(texts[2]).toContain("TURN_THREE_CONTEXT");
    expect(texts[2]).not.toContain("TURN_TWO_CONTEXT");
    // 每回合追加的内容远小于第一条完整提示词。
    for (const update of texts.slice(1)) expect(update.length * 3).toBeLessThan(texts[0]!.length);
  });
}
