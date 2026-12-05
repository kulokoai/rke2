"use client";

/**
 * DOC-08 — one place for everything about a document: summary, governance,
 * legal hold, and its own pipeline history. Opens as a full-width row under
 * the document (the same place the Govern / Compartment editors open).
 *
 * Reads only GET /api/documents/{name}/details (source.view, answered only
 * for a document the caller can already see in the register) and, for
 * documents.legalhold holders, GET /api/documents/{name}/hold. Nothing here
 * changes state; the actions stay in the row's Manage menu.
 */

import { useEffect, useState } from "react";
import { cp, getDocumentHold, type HoldEvent, type HoldInfo } from "@/lib/api/controlPlane";
import { formatIdentity } from "@/lib/identity";
import {
  eventDisplayName,
  rowDisplayName,
  type DocumentDetails as Details,
  type RegisterRow
} from "@/components/upload/documentTypes";
import { failureReason, shortDate, stageLabel } from "@/components/upload/documentCopy";
import { useTerms } from "@/lib/terms";

// DOC-09: the hold route adds readable names beside the ids.
type HoldView = {
  held: boolean;
  hold: (HoldInfo & { applied_by_name?: string | null }) | null;
  history: Array<HoldEvent & { actor_name?: string | null }>;
};

export function DocumentDetailsPanel({
  doc,
  canLegalHold,
  canReindex,
  reloadKey
}: {
  doc: RegisterRow;
  canLegalHold: boolean;
  canReindex: boolean;
  /** Bumped by the parent after an action on this document, to re-read. */
  reloadKey: number;
}) {
  const w = useTerms();
  const [details, setDetails] = useState<Details | null>(null);
  const [failed, setFailed] = useState(false);
  const [hold, setHold] = useState<HoldView | null>(null);

  useEffect(() => {
    let live = true;
    setFailed(false);
    cp<Details>(`/api/documents/${encodeURIComponent(doc.name)}/details`)
      .then((d) => live && setDetails(d))
      .catch(() => live && setFailed(true));
    if (canLegalHold) {
      getDocumentHold(doc.name)
        .then((h) => live && setHold(h as HoldView))
        .catch(() => live && setHold(null));
    }
    return () => {
      live = false;
    };
  }, [doc.name, canLegalHold, reloadKey]);

  const g = doc.governance;
  const ext = details?.extraction;

  return (
    <div className="k-docs-detail" data-testid="document-details">
      <section className="k-docs-detail-sec" aria-label="Summary">
        <h3>Summary</h3>
        <dl>
          <dt>{w.sens}</dt>
          <dd>{doc.classification.display_label}</dd>
          <dt>Status</dt>
          <dd>
            {doc.status === "no-content" ? "no content" : doc.status}
            {doc.status === "attention" ? (
              <span className="k-docs-detail-reason">{failureReason(doc.failure?.kind)}</span>
            ) : null}
          </dd>
          <dt>Searchable chunks</dt>
          <dd>{doc.vector_count}</dd>
          {doc.page_count > 0 ? (
            <>
              <dt>Split parts</dt>
              <dd>{doc.page_count}</dd>
            </>
          ) : null}
          <dt>Added</dt>
          <dd title={doc.first_seen ? new Date(doc.first_seen).toLocaleString() : undefined}>
            {shortDate(doc.first_seen)}
          </dd>
          {/* DOC-26: classified_by is rewritten by every re-upload, so it is
              honestly "last uploaded by", not "added by". */}
          <dt>Last uploaded by</dt>
          <dd>
            {details?.last_uploaded_by
              ? `${formatIdentity(details.last_uploaded_by.display_name, details.last_uploaded_by.username)}${
                  details.last_uploaded_at ? `, ${shortDate(details.last_uploaded_at)}` : ""
                }`
              : details
                ? "Not recorded (added before uploads were tracked)"
                : "…"}
          </dd>
          {/* DOC-31: who did the text extraction for the current content. */}
          <dt>Text extraction</dt>
          <dd>
            {!details
              ? "…"
              : !ext
                ? "Not recorded"
                : ext.by === "workstation"
                  ? "Kuloko Prep on a workstation (verified)"
                  : ext.via_prep
                    ? `On the appliance — sent from Kuloko Prep, whose extraction was not used${ext.reason ? `: ${ext.reason}` : ""}`
                    : "On the appliance"}
          </dd>
          {/* A video with no chunks yet is usually waiting for the video
              worker, which takes one at a time. Say so, rather than leave an
              empty document that looks broken. No position or count: that
              would reveal other people's uploads (D4). A video a workstation
              prepared is only finished here: frames it did not describe, then
              indexing - never "prepared on the appliance". */}
          {details?.video_state && (
            <>
              <dt>Video</dt>
              <dd data-testid="document-video-state">
                {ext?.by === "workstation"
                  ? details.video_state === "queued"
                    ? "Prepared on a workstation. Waiting its turn — the appliance finishes one video at a time. It becomes searchable after that."
                    : "Prepared on a workstation. The appliance is describing any frames the workstation did not, then indexing it. It becomes searchable when that finishes."
                  : details.video_state === "queued"
                    ? "Waiting its turn — the appliance prepares one video at a time. It becomes searchable after that."
                    : "Being prepared on the appliance now. It becomes searchable when that finishes."}
              </dd>
            </>
          )}
        </dl>
        {failed ? <p className="k-muted">Could not load the rest of this document&apos;s details.</p> : null}
      </section>

      <section className="k-docs-detail-sec" aria-label="Governance">
        <h3>Governance</h3>
        {g ? (
          <dl>
            <dt>Owner</dt>
            <dd>{g.owner ? formatIdentity(g.owner.display_name, g.owner.username) : "—"}</dd>
            <dt>Department</dt>
            <dd>{g.department || "—"}</dd>
            <dt>Tags</dt>
            <dd>{g.tags.length ? g.tags.join(", ") : "—"}</dd>
            <dt>Source system</dt>
            <dd>{g.source_system || "—"}</dd>
            <dt>Review interval</dt>
            <dd>{g.review_interval_days != null ? `${g.review_interval_days} days` : "Not set"}</dd>
            <dt>Last reviewed</dt>
            <dd>{g.review_date ?? "Never"}</dd>
            <dt>Expiry date</dt>
            <dd>{g.expiry_date ?? "—"}</dd>
          </dl>
        ) : (
          <p className="k-muted">No governance recorded.</p>
        )}
        <p className="k-docs-detail-reason">{doc.freshness.reason}</p>
      </section>

      {doc.legal_hold || canLegalHold ? (
        <section className="k-docs-detail-sec" aria-label="Legal hold">
          <h3>Legal hold</h3>
          {doc.legal_hold ? (
            <p>
              Under hold since {shortDate(doc.legal_hold.applied_at)}
              {hold?.hold?.applied_by_name ? `, placed by ${hold.hold.applied_by_name}` : ""}. Reason:{" "}
              {doc.legal_hold.reason}
            </p>
          ) : (
            <p className="k-muted">Not under hold.</p>
          )}
          {canLegalHold && hold && hold.history.length > 0 ? (
            <ol className="k-docs-detail-history" aria-label="Hold history">
              {hold.history.map((h, i) => (
                <li key={`${h.occurred_at}-${i}`}>
                  {shortDate(h.occurred_at)} — {h.event === "applied" ? "Placed" : "Released"}
                  {h.actor_name ? ` by ${h.actor_name}` : ""}
                  {h.reason ? `: ${h.reason}` : h.event === "released" ? " (no reason given)" : ""}
                </li>
              ))}
            </ol>
          ) : null}
        </section>
      ) : null}

      <section className="k-docs-detail-sec k-docs-detail-wide" aria-label="Pipeline history">
        <h3>Pipeline history</h3>
        {!details ? (
          <p className="k-muted">{failed ? "Not available." : "Loading…"}</p>
        ) : details.events.length === 0 ? (
          <p className="k-muted">No pipeline events recorded for this document.</p>
        ) : (
          <table className="k-table">
            <thead>
              <tr>
                <th>Time</th>
                <th>Stage</th>
                <th>Attempt</th>
                <th>Chunks</th>
              </tr>
            </thead>
            <tbody>
              {details.events.map((e) => (
                <tr key={`${e.display_name}:${e.seq}`}>
                  <td style={{ whiteSpace: "nowrap" }}>{new Date(e.ts).toLocaleString()}</td>
                  <td>
                    {stageLabel(e.stage)}
                    {/* A split part's events: its own name, shown as people
                        know it (WP-AC2) — never repeating the document's. */}
                    {e.display_name && e.display_name !== doc.name &&
                    eventDisplayName(e) !== rowDisplayName(doc)
                      ? ` (${eventDisplayName(e)})`
                      : ""}
                    {e.stage === "failed" ? (
                      <span className="k-docs-detail-reason">{failureReason(e.failure_kind)}</span>
                    ) : null}
                  </td>
                  <td>{e.attempt_number ?? "—"}</td>
                  <td>{e.chunk_count ?? "—"}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
        {canReindex && (doc.status === "attention" || doc.status === "no-content") ? (
          <p className="k-muted">Retry is in this document&apos;s Manage menu.</p>
        ) : null}
      </section>
    </div>
  );
}
