"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import { Printer } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { CompartmentChip } from "@/components/ui/CompartmentChip";
import { DashboardRenderer } from "@/components/dashboard/DashboardRenderer";
import { clearanceChipClass } from "@/lib/chips";
import { dedupeSources } from "@/lib/chat/sources";
import { dashboardMarking, MARKING_NOT_RECORDED } from "@/lib/dashboard/marking";
import {
  loadDashboardPayload,
  loadDashboardProvenance,
  type DashboardProvenance
} from "@/lib/dashboard/storage";
import { parseDashboardPayload, type DashboardPayload } from "@/types/dashboard";
import { useTerms } from "@/lib/terms";

type LoadState = "loading" | "missing" | "malformed" | "ready";

function conversationHref(id: string) {
  return `/chat?conversationId=${encodeURIComponent(id)}`;
}

function formatGeneratedAt(iso: string | undefined) {
  if (!iso) return null;
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? null : d.toLocaleString();
}

export function GeneratedDashboardPage({
  dashboardId,
  conversationId
}: {
  dashboardId: string;
  // WFL-12: the `?c=` the chat card puts on the link. Only ever used to build
  // a link to /chat, whose conversation fetch is owner-scoped — a wrong value
  // changes nothing on this page.
  conversationId?: string;
}) {
  const w = useTerms();
  const [dashboard, setDashboard] = useState<DashboardPayload | null>(null);
  const [provenance, setProvenance] = useState<DashboardProvenance | null>(null);
  const [state, setState] = useState<LoadState>("loading");

  useEffect(() => {
    const stored = loadDashboardPayload(dashboardId);
    if (!stored) {
      setState("missing");
      return;
    }
    const parsed = parseDashboardPayload(stored);
    if (parsed.success) {
      setDashboard(parsed.data);
      setProvenance(loadDashboardProvenance(dashboardId));
      setState("ready");
    } else {
      setState("malformed");
    }
  }, [dashboardId]);

  const fromConversation = provenance?.conversationId ?? conversationId ?? null;

  if (state === "loading") {
    return (
      <main className="generatedDashboardPage">
        <Card>
          <CardContent className="pt-6 text-sm text-muted-foreground">Loading dashboard...</CardContent>
        </Card>
      </main>
    );
  }

  if (state !== "ready" || !dashboard) {
    // WFL-12 / WFL-24: two honest states. "Not found" no longer claims the
    // dashboard is gone for good — it lives in its conversation — and a
    // payload that fails validation gets its own heading instead of being
    // told it both doesn't exist and is broken.
    const malformed = state === "malformed";
    return (
      <main className="generatedDashboardPage">
        <Card>
          <CardContent className="space-y-4 pt-6">
            <div>
              <h1 className="text-2xl font-semibold">
                {malformed ? "This dashboard couldn't be displayed" : "Dashboard not found"}
              </h1>
              <p className="mt-2 text-sm text-muted-foreground">
                {malformed
                  ? "Regenerate it from the conversation that produced it."
                  : "Open the conversation that produced this dashboard to view it again."}
              </p>
            </div>
            <div className="k-gap-wfl-dash-links">
              {fromConversation ? (
                <Button asChild>
                  <Link href={conversationHref(fromConversation)}>Open the conversation this came from</Link>
                </Button>
              ) : null}
              <Button asChild variant={fromConversation ? "secondary" : "default"}>
                <Link href="/chat">Back to chat</Link>
              </Button>
            </div>
          </CardContent>
        </Card>
      </main>
    );
  }

  // WFL-02: the marking comes only from this answer's delivered sources.
  const marking = provenance ? dashboardMarking(provenance.sources) : null;
  const markingText = marking ? marking.display_label.toUpperCase() : w.notRecorded;
  const sources = dedupeSources(provenance?.sources);
  const generatedAt = formatGeneratedAt(provenance?.generatedAt);

  return (
    <main className="generatedDashboardPage">
      {/* WFL-02: screen banner, repeated at the top and bottom of every
          printed page by the print stylesheet. */}
      <div
        className={marking ? `k-gap-wfl-marking ${clearanceChipClass(Math.min(Math.max(marking.rank, 0), 3))}` : "k-gap-wfl-marking k-gap-wfl-marking-unknown"}
        role="note"
        aria-label={`${w.sens} marking: ${markingText}`}
        data-testid="dashboard-marking"
      >
        {markingText}
      </div>
      <div className="k-gap-wfl-marking k-gap-wfl-marking-footer" aria-hidden="true">
        {markingText}
      </div>

      <header className="generatedDashboardHeader">
        <div>
          <p className="text-sm text-muted-foreground">Generated dashboard</p>
          <h1 className="text-3xl font-bold tracking-tight">{dashboard.title}</h1>
          <p className="mt-2 max-w-3xl text-sm text-muted-foreground">{dashboard.executiveSummary}</p>
        </div>
        <div className="generatedDashboardActions">
          {fromConversation ? (
            <Button asChild variant="secondary">
              <Link href={conversationHref(fromConversation)}>Back to conversation</Link>
            </Button>
          ) : null}
          <Button variant="secondary" onClick={() => window.print()}>
            <Printer className="h-4 w-4" aria-hidden="true" />
            Print / Save as PDF
          </Button>
          <Button type="button" variant="secondary" disabled title="PDF export is not available on this appliance">
            Download PDF
          </Button>
        </div>
      </header>

      <p className="mb-4 text-sm text-muted-foreground generatedDashboardActions">
        PDF export is not available on this appliance. Use Print, or your browser&apos;s print-to-PDF.
      </p>
      <DashboardRenderer json={dashboard} compact={false} />

      {/* WFL-03: where the figures came from, and who produced them. Lists
          only the sources this viewer's answer carried — never a count of
          anything withheld. Prints with the page. */}
      <section className="k-gap-wfl-provenance" aria-label="Where these figures came from">
        <p className="k-gap-wfl-ai-note">
          <strong>AI-generated.</strong> Figures were generated by the AI from the documents
          listed; verify before relying on them.
        </p>
        <dl className="k-gap-wfl-prov-meta">
          {provenance?.question ? (<><dt>Question</dt><dd>{provenance.question}</dd></>) : null}
          {generatedAt ? (<><dt>Generated</dt><dd>{generatedAt}</dd></>) : null}
          {provenance?.model ? (<><dt>Model</dt><dd>{provenance.model}</dd></>) : null}
        </dl>
        {provenance?.sources === undefined ? (
          <p className="text-sm text-muted-foreground">The documents behind this dashboard were not recorded.</p>
        ) : sources.length === 0 ? (
          <p className="text-sm text-muted-foreground">The answer behind this dashboard used no documents.</p>
        ) : (
          <>
            <h2 className="k-gap-wfl-prov-heading">
              Based on {sources.length} document{sources.length === 1 ? "" : "s"}
            </h2>
            <ul className="k-gap-wfl-prov-sources">
              {sources.map((s) => (
                <li key={s.documentId ?? s.source}>
                  <span>{s.displayName ?? s.source}</span>
                  {s.classification ? (
                    <span
                      className={clearanceChipClass(Math.min(Math.max(s.classification.rank, 0), 3))}
                      aria-label={`${w.sens}: ${s.classification.display_label}`}
                    >
                      {s.classification.display_label}
                    </span>
                  ) : null}
                  {/* WP-C5: present only when the viewer covers it (D4). */}
                  <CompartmentChip labels={s.labels} />
                </li>
              ))}
            </ul>
          </>
        )}
      </section>
    </main>
  );
}
