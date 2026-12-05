"use client";

import Link from "next/link";
import type { FormEvent } from "react";
import { useState } from "react";
import { Download, RefreshCw } from "lucide-react";
import { Button } from "@/components/ui/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardFooter,
  CardHeader,
  CardTitle
} from "@/components/ui/card";
import { DashboardRenderer } from "@/components/dashboard/DashboardRenderer";
import type { DashboardPayload } from "@/types/dashboard";

export function DashboardChatCard({
  payload,
  onRegenerate,
  regenerating,
  regenerateDisabled,
  conversationId
}: {
  payload: DashboardPayload;
  onRegenerate: (additionalInstructions: string) => Promise<void>;
  regenerating?: boolean;
  regenerateDisabled?: boolean;
  // WFL-12: carried on the full-page link so the page can lead back here.
  conversationId?: string | null;
}) {
  const [instructions, setInstructions] = useState("");
  const fullHref =
    `/dashboard/${encodeURIComponent(payload.id)}` +
    (conversationId ? `?c=${encodeURIComponent(conversationId)}` : "");

  async function onSubmitRegenerate(event: FormEvent) {
    event.preventDefault();
    await onRegenerate(instructions);
    setInstructions("");
  }

  return (
    <Card className="dashboardChatCard max-w-4xl border-2">
      <CardHeader className="gap-3">
        <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
          <div>
            <CardTitle className="text-xl">{payload.title}</CardTitle>
            <CardDescription className="mt-2">{payload.executiveSummary}</CardDescription>
          </div>
          <Button asChild variant="secondary" size="sm">
            <Link href={fullHref}>View Full Dashboard</Link>
          </Button>
        </div>
      </CardHeader>
      <CardContent>
        <DashboardRenderer json={payload} compact />
      </CardContent>
      <CardFooter className="flex-col items-stretch gap-3">
        <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
          <div className="flex flex-wrap gap-2">
            <Button
              type="button"
              variant="secondary"
              size="sm"
              disabled
              title="PDF export is not available on this appliance"
            >
              <Download className="h-4 w-4" aria-hidden="true" />
              Download PDF
            </Button>
          </div>
          <form className="dashboardRegenerateForm" onSubmit={onSubmitRegenerate}>
            <input
              value={instructions}
              onChange={(event) => setInstructions(event.target.value)}
              placeholder="Optional: make the bar chart stacked"
              aria-label="Dashboard regeneration instructions"
            />
            <Button type="submit" size="sm" disabled={regenerating || regenerateDisabled}>
              <RefreshCw className="h-4 w-4" aria-hidden="true" />
              {regenerating ? "Regenerating..." : "Regenerate"}
            </Button>
          </form>
        </div>
      </CardFooter>
    </Card>
  );
}
