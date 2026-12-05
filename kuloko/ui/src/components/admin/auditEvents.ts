/**
 * AUD-04 — what each audit action means, in plain words, and the categories
 * the Audit Log filter offers instead of a free-text prefix.
 *
 * A static map, built from the action names the backend passes to audit()
 * (grep `audit(` under backend/kuloko_api). The server filters by action
 * PREFIX, so a category is one prefix and an action is its full name. An
 * action not listed here still shows its raw name and lands under "Other"
 * — like GroupsScreen's SLUG_CATEGORIES, nothing new is ever hidden.
 *
 * Sentences use only what the row's own `detail` already carries; they add
 * no lookup and reveal nothing the raw JSON does not.
 */

export type AuditCategory = { prefix: string; label: string; actions: string[] };

export const AUDIT_CATEGORIES: AuditCategory[] = [
  { prefix: "auth.", label: "Sign-in", actions: [
    "auth.login.success", "auth.login.failure", "auth.lockout", "auth.logout", "auth.totp.enrolled"] },
  { prefix: "authz.", label: "Permission refusals", actions: ["authz.denied"] },
  { prefix: "user.", label: "Users", actions: [
    "user.created", "user.updated", "user.deactivated", "user.password.changed",
    "user.password.reset", "user.totp.reset"] },
  { prefix: "group.", label: "Groups", actions: [
    "group.created", "group.updated", "group.deleted", "group.members.updated",
    "group.permissions.updated", "group.ceiling.updated", "group.upload_profile.updated"] },
  { prefix: "compartment.", label: "Compartments", actions: [
    "compartment.created", "compartment.relabeled", "compartment.deactivated",
    "compartment.reactivated", "compartment.retired", "compartment.membership.granted",
    "compartment.membership.revoked", "compartment.legalhold.applied",
    "compartment.legalhold.released", "compartment.visibility.updated"] },
  { prefix: "document.", label: "Documents", actions: [
    "document.download", "document.labels.updated", "document.compartment.updated",
    "document.governance.updated",
    "document.reviewed", "document.purge", "document.legalhold.applied",
    "document.legalhold.released"] },
  { prefix: "ingest.", label: "Uploads", actions: ["ingest.upload", "ingest.rejected", "ingest.denied"] },
  { prefix: "prep.", label: "Document prep", actions: ["prep.token", "prep.submit"] },
  { prefix: "query.", label: "Queries", actions: ["query.run", "query.model_refused"] },
  { prefix: "prompt.", label: "Prompts", actions: [
    "prompt.create", "prompt.update", "prompt.delete", "prompt.import", "prompt.test",
    "prompt.use", "prompt.denied"] },
  { prefix: "agent.", label: "Research agents", actions: [
    "agent.created", "agent.updated", "agent.run.planned", "agent.run.started",
    "agent.run.retrieval", "agent.run.completed", "agent.run.failed", "agent.run.refused",
    "agent.brief.download"] },
  { prefix: "agent_brief.", label: "Agent briefs", actions: [
    "agent_brief.legalhold.applied", "agent_brief.legalhold.released"] },
  { prefix: "workflow.", label: "Workflows", actions: [
    "workflow.created", "workflow.updated", "workflow.deleted", "workflow.denied",
    "workflow.deploy.refused"] },
  { prefix: "model.", label: "Models", actions: [
    "model.catalog.created", "model.catalog.updated", "model.catalog.deleted"] },
  { prefix: "policy.", label: "Retrieval policies", actions: ["policy.updated"] },
  { prefix: "audit.", label: "Audit log", actions: ["audit.exported"] },
  { prefix: "app.", label: "System", actions: ["app.start"] }
];

/** The category label for an action, or "Other". */
export function categoryOf(action: string): string {
  return AUDIT_CATEGORIES.find((c) => action.startsWith(c.prefix))?.label ?? "Other";
}

const STATIC: Record<string, string> = {
  "auth.login.success": "Signed in",
  "auth.login.failure": "Sign-in failed",
  "auth.lockout": "Sign-in locked after repeated failures",
  "auth.logout": "Signed out",
  "auth.totp.enrolled": "Set up two-factor authentication",
  "authz.denied": "Refused: lacks the permission this needs",
  "user.created": "Created a user account",
  "user.updated": "Changed a user account",
  "user.deactivated": "Deactivated a user account",
  "user.password.changed": "Changed their own password",
  "user.password.reset": "Reset a user's password",
  "user.totp.reset": "Reset a user's two-factor authentication",
  "group.created": "Created a role",
  "group.updated": "Changed a role",
  "group.deleted": "Deleted a role",
  "group.members.updated": "Changed who has a role",
  "group.permissions.updated": "Changed a role's permissions",
  "group.ceiling.updated": "Changed which levels a role can see",
  // WP-AC4b: a role's default labels (the upload profile).
  "group.upload_profile.updated": "Changed a role's default topics",
  "compartment.created": "Created a topic",
  "compartment.relabeled": "Renamed a topic",
  "compartment.deactivated": "Made a topic dormant",
  "compartment.reactivated": "Reactivated a topic",
  "compartment.retired": "Retired a topic",
  "compartment.membership.granted": "Gave a role a topic",
  "compartment.membership.revoked": "Took a topic from a role",
  "compartment.legalhold.applied": "Put a topic on legal hold",
  "compartment.legalhold.released": "Released a topic's legal hold",
  // WP-AC4b: open <-> need-to-know.
  "compartment.visibility.updated": "Changed whether a topic is listed or unlisted",
  "document.download": "Downloaded a document",
  // WP-AC4a: labels (many per document); the old action stays for history.
  "document.labels.updated": "Changed a document's topics",
  "document.compartment.updated": "Changed a document's topic",
  "document.governance.updated": "Changed a document's governance fields",
  "document.reviewed": "Recorded a document review",
  "document.purge": "Purged a document",
  "document.legalhold.applied": "Put a document on legal hold",
  "document.legalhold.released": "Released a document's legal hold",
  "ingest.upload": "Uploaded a document",
  "ingest.rejected": "Upload rejected",
  "ingest.denied": "Upload refused",
  "prep.token": "Started a document-prep session",
  "prep.submit": "Submitted a prepared document",
  "query.run": "Ran a query",
  "query.model_refused": "Query refused: model not allowed",
  "prompt.create": "Created a prompt",
  "prompt.update": "Changed a prompt",
  "prompt.delete": "Deleted a prompt",
  "prompt.import": "Imported prompts",
  "prompt.test": "Tested a prompt",
  "prompt.use": "Used a prompt",
  "prompt.denied": "Prompt action refused",
  "agent.created": "Created a research agent",
  "agent.updated": "Changed a research agent",
  "agent.run.planned": "Planned an agent run",
  "agent.run.started": "Started an agent run",
  "agent.run.retrieval": "Agent run retrieved documents",
  "agent.run.completed": "Agent run completed",
  "agent.run.failed": "Agent run failed",
  "agent.run.refused": "Agent run refused",
  "agent.brief.download": "Downloaded an agent brief",
  "agent_brief.legalhold.applied": "Put an agent brief on legal hold",
  "agent_brief.legalhold.released": "Released an agent brief's legal hold",
  "workflow.created": "Created a workflow",
  "workflow.updated": "Changed a workflow",
  "workflow.deleted": "Deleted a workflow",
  "workflow.denied": "Workflow action refused",
  "workflow.deploy.refused": "Workflow deploy refused",
  "model.catalog.created": "Added a model",
  "model.catalog.updated": "Changed a model",
  "model.catalog.deleted": "Removed a model",
  "policy.updated": "Changed a retrieval policy",
  "audit.exported": "Exported the audit log",
  "app.start": "Appliance service started"
};

function str(detail: Record<string, unknown>, key: string): string | null {
  const v = detail?.[key];
  return typeof v === "string" && v.trim() ? v : null;
}

/**
 * A plain sentence for one event, or null for an action this map does not
 * know (the raw name is always shown alongside, so nothing is lost).
 */
export function describeEvent(action: string, detail: Record<string, unknown>, success: boolean): string | null {
  const d = detail ?? {};
  const filename = str(d, "filename");
  const username = str(d, "username");
  const name = str(d, "name");
  const key = str(d, "key");
  let text: string | null = STATIC[action] ?? null;

  switch (action) {
    case "compartment.membership.granted":
      if (str(d, "group_name") && key) text = `Gave ${str(d, "group_name")} the topic ${key}`;
      break;
    case "compartment.membership.revoked":
      if (str(d, "group_name") && key) text = `Took the topic ${key} from ${str(d, "group_name")}`;
      break;
    case "compartment.relabeled":
      if (key && str(d, "new_label")) text = `Renamed topic ${key} to “${str(d, "new_label")}”`;
      break;
    case "compartment.visibility.updated": {
      // WP-AC4b: `from` / `to` are 'open' | 'need_to_know'.
      const kind = (v: unknown) => (v === "open" ? "listed" : v === "need_to_know" ? "unlisted" : null);
      if (key && kind(d.to)) text = `Made topic ${key} ${kind(d.to)}`;
      else if (key) text = `${STATIC[action]}: ${key}`;
      break;
    }
    case "compartment.created":
    case "compartment.deactivated":
    case "compartment.reactivated":
    case "compartment.retired":
      if (key) text = `${STATIC[action]}: ${key}`;
      break;
    case "document.compartment.updated":
      if (filename && success && ("from" in d || "to" in d)) {
        const from = str(d, "from") ?? "no topic";
        const to = str(d, "to") ?? "no topic";
        text = `Moved ${filename} from ${from} to ${to}`;
      } else if (filename) {
        text = `${STATIC[action]}: ${filename}`;
      }
      break;
    case "document.labels.updated": {
      // WP-AC4a: `from` / `to` are lists of label keys.
      const keys = (v: unknown) =>
        Array.isArray(v) && v.length > 0 ? (v as unknown[]).map(String).join(", ") : "no topics";
      if (filename && success && ("from" in d || "to" in d)) {
        text = `Changed ${filename}'s topics from ${keys(d.from)} to ${keys(d.to)}`;
      } else if (filename) {
        text = `${STATIC[action]}: ${filename}`;
      }
      break;
    }
    case "authz.denied": {
      const req = str(d, "required") ??
        (Array.isArray(d.required_any) ? (d.required_any as unknown[]).join(" or ") : null);
      if (req) text = `Refused: needs ${req}`;
      break;
    }
    default:
      if (text && (action.startsWith("user.") || action.startsWith("auth.")) && username) {
        text = `${text}: ${username}`;
      } else if (text && action.startsWith("group.") && name) {
        text = `${text}: ${name}`;
      } else if (text && filename) {
        text = `${text}: ${filename}`;
      }
  }

  // A failed row must not read as if the thing happened ("Downloaded …").
  if (text && !success && !ALREADY_FAILURE.test(action)) {
    const target = filename ?? username ?? name ?? key;
    const base = FAILED[action] ?? `Failed: ${STATIC[action] ?? action}`;
    const reason = str(d, "reason");
    text = `${base}${target ? `: ${target}` : ""}${reason ? ` (${reason})` : ""}`;
  }
  return text;
}

// Actions whose own wording already says it did not succeed.
const ALREADY_FAILURE = /(\.failure|\.lockout|\.denied|\.refused|\.failed|\.rejected|model_refused)$/;

const FAILED: Record<string, string> = {
  "document.download": "Download refused",
  "document.purge": "Purge refused",
  "document.labels.updated": "Label change refused",
  "document.compartment.updated": "Compartment change refused",
  "agent.brief.download": "Brief download refused"
};
