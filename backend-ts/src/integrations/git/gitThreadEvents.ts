const FAILED_CHECK_CONCLUSIONS = new Set(["failure", "timed_out", "action_required", "startup_failure", "failed"]);
const TRUSTED_ASSOCIATIONS = new Set(["OWNER", "MEMBER", "COLLABORATOR"]);

/**
 * The part of a Git event that is feedback for the Work: failed checks
 * (system facts) and review feedback. Reviews count as authorized only from
 * repository owners, members or collaborators; everything else is kept as an
 * untrusted supplement. Successful checks, pushes and deployments are not
 * feedback.
 */
export function gitThreadEvent(normalized: { event_type: string; external_id: string; payload: Record<string, unknown> }): { authorized: boolean; text: string; threadRef: string } | null {
  const payload = normalized.payload;
  const pull = objectValue(payload.pull_request);
  const mergeRequest = objectValue(payload.merge_request);
  const threadRef = firstText(pull.number, mergeRequest.iid, objectValue(payload.object_attributes).iid, normalized.external_id);
  if (normalized.event_type === "check") {
    const run = objectValue(payload.check_run);
    const suite = objectValue(payload.check_suite);
    const workflow = objectValue(payload.workflow_run);
    const pipeline = objectValue(payload.object_attributes);
    const conclusion = firstText(run.conclusion, suite.conclusion, workflow.conclusion, pipeline.status).toLowerCase();
    if (!FAILED_CHECK_CONCLUSIONS.has(conclusion)) return null;
    const name = firstText(run.name, workflow.name, suite.app && objectValue(suite.app).name, pipeline.ref, "CI");
    const summary = firstText(objectValue(run.output).summary, objectValue(run.output).title, run.details_url, workflow.html_url, pipeline.url);
    return { authorized: true, text: `CI check "${name}" concluded ${conclusion}.${summary ? ` ${summary}` : ""}`, threadRef: `check:${threadRef}` };
  }
  if (normalized.event_type === "review") {
    const review = objectValue(payload.review);
    const comment = objectValue(payload.comment);
    const note = objectValue(payload.object_attributes);
    const body = firstText(review.body, comment.body, note.note);
    const state = firstText(review.state).toLowerCase();
    if (body === "" && state !== "changes_requested") return null;
    const association = firstText(review.author_association, comment.author_association).toUpperCase();
    const authorized = TRUSTED_ASSOCIATIONS.has(association) && (state === "changes_requested" || state === "" || state === "commented");
    const path = firstText(comment.path);
    return {
      authorized,
      text: [state === "changes_requested" ? "Changes requested." : "", path ? `${path}:` : "", body].filter(Boolean).join(" "),
      threadRef: `review:${threadRef}`
    };
  }
  return null;
}

function objectValue(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : {};
}

function firstText(...values: unknown[]): string {
  return values.map((value) => typeof value === "string" ? value.trim() : value === undefined || value === null ? "" : String(value).trim()).find(Boolean) ?? "";
}
