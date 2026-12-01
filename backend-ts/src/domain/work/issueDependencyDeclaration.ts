import { bt } from "../../i18n/text.ts";
const DEPENDENCY_HEADING = /^#{1,6}\s*(?:依赖|dependencies?)\s*$/i;
const NEXT_HEADING = /^#{1,6}\s+/;
const ISSUE_REFERENCE = /(?:\bIssue\s*)?#(\d+)\b/gi;
const NO_DEPENDENCY = /^(?:[-*]\s*)?(?:无|没有|none|n\/a|not applicable)[。.\s]*$/i;

type IssueDependencyDeclaration = {
  error: string;
  issue_ids: number[];
  present: boolean;
};

export function normalizeIssueDependencyDeclaration(
  explicit: unknown,
  description: string
): IssueDependencyDeclaration {
  if (explicit !== undefined) {
    if (!Array.isArray(explicit)) {
      throw new Error(bt("b.domain.work.issueDependencyDeclaration.1"));
    }
    const issueIDs = positiveIssueIDs(explicit);
    const duplicate = issueIDs.find((id, index) => issueIDs.indexOf(id) !== index);
    if (duplicate !== undefined) {
      throw new Error(bt("b.domain.work.issueDependencyDeclaration.2", { duplicate }));
    }
    return {
      error: "",
      issue_ids: issueIDs.sort((left, right) => left - right),
      present: true
    };
  }
  return parseIssueDependencyDeclaration(description);
}

export function assertIssueDependencyDeclarationMatches(
  description: string,
  dependencyIssueIDs: number[]
): void {
  const declaration = parseIssueDependencyDeclaration(description);
  if (!declaration.present) return;
  if (declaration.error !== "") throw new Error(declaration.error);
  const expected = [...dependencyIssueIDs].sort((left, right) => left - right);
  if (JSON.stringify(declaration.issue_ids) !== JSON.stringify(expected)) {
    throw new Error(bt("b.domain.work.issueDependencyDeclaration.3"));
  }
}

export function parseIssueDependencyDeclaration(description: string): IssueDependencyDeclaration {
  const lines = description.replace(/\r\n?/g, "\n").split("\n");
  const headingIndex = lines.findIndex((line) => DEPENDENCY_HEADING.test(line.trim()));
  if (headingIndex < 0) return { error: "", issue_ids: [], present: false };
  const section: string[] = [];
  for (let index = headingIndex + 1; index < lines.length; index += 1) {
    if (NEXT_HEADING.test(lines[index]!.trim())) break;
    section.push(lines[index]!);
  }
  const content = section.join("\n").trim();
  if (content === "" || content.split("\n").every((line) => line.trim() === "" || NO_DEPENDENCY.test(line.trim()))) {
    return { error: "", issue_ids: [], present: true };
  }
  const ids = [...content.matchAll(ISSUE_REFERENCE)].map((match) => Number.parseInt(match[1]!, 10));
  if (ids.length === 0) {
    return {
      error: bt("b.domain.work.issueDependencyDeclaration.4"),
      issue_ids: [],
      present: true
    };
  }
  return { error: "", issue_ids: uniquePositiveIssueIDs(ids), present: true };
}

function uniquePositiveIssueIDs(values: unknown[]): number[] {
  return [...new Set(positiveIssueIDs(values))].sort((left, right) => left - right);
}

function positiveIssueIDs(values: unknown[]): number[] {
  return values.map((value) => {
    if (typeof value !== "number" || !Number.isSafeInteger(value) || value <= 0) {
      throw new Error(bt("b.domain.work.issueDependencyDeclaration.5"));
    }
    return value;
  });
}
