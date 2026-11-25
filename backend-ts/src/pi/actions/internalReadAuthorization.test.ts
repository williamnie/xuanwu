import { describe, expect, test } from "bun:test";
import { gatePiActionEnvelope } from "./actionGate.ts";
import { normalizePiActionEnvelope } from "./actionEnvelope.ts";
import { piInternalReadAuthorization } from "./internalReadAuthorization.ts";

describe("PI internal read authorization", () => {
  test("allows project-scoped Session/repository reads but keeps issue_read on the exact Issue", () => {
    const policy = piInternalReadAuthorization({
      issueID: 841,
      projectID: "demo",
      toolNames: ["issue_read", "session_read_summary", "repo_search"]
    });

    expect(decision(policy, "session.read_summary", { session_key: "codex:841" })).toBe("execute");
    expect(decision(policy, "repo.search", { query: "provider" })).toBe("execute");
    expect(decision(policy, "issue.read", { id: 841 }, 841)).toBe("execute");
    expect(decision(policy, "issue.read", { id: 842 }, 842)).toBe("deny");
  });

  test("reads an Issue the current body names in another project, and nothing else there", () => {
    const policy = piInternalReadAuthorization({
      issueID: 1156,
      projectID: "demo",
      referencedIssues: [{ id: 1155, projectID: "other" }],
      toolNames: ["issue_read", "session_read_summary", "repo_search"]
    });

    expect(decision(policy, "issue.read", { id: 1156 }, 1156)).toBe("execute");
    expect(decision(policy, "issue.read", { id: 1155 }, 1155, "other")).toBe("execute");
    expect(decision(policy, "issue.read", { id: 1154 }, 1154, "other")).toBe("deny");
    expect(decision(policy, "session.read_summary", { session_key: "codex:1155" }, 1155, "other")).toBe("deny");
    expect(decision(policy, "repo.search", { query: "purchase" }, undefined, "other")).toBe("deny");
  });
});

function decision(
  policy: ReturnType<typeof piInternalReadAuthorization>,
  actionType: string,
  payload: Record<string, unknown>,
  issueID?: number,
  projectID = "demo"
) {
  return gatePiActionEnvelope(normalizePiActionEnvelope({
    action_type: actionType,
    issue_id: issueID,
    payload,
    project_id: projectID,
    source: "test"
  }), policy).decision;
}
