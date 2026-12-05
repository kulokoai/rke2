"use client";

/**
 * "What does this page do?" — a plain-language panel on the set-up and admin
 * screens (lib/help/explainers.tsx). Open the first time; once closed it
 * stays closed for this browser (a per-viewer convenience only).
 * ADMIN SCREENS ONLY — see explainers.tsx for why.
 *
 * Terminology ruling (2026-11-06): the examples name the appliance's own
 * levels as they are now. The admin pages load them once
 * (GET /api/classifications); the set-up wizard passes the names being set up.
 */
import { useEffect, useState } from "react";
import { explain, helpContext, type HelpLevel, type HelpTopic } from "@/lib/help/explainers";
import { useApplianceProfile } from "@/lib/applianceProfile";
import { getClassifications } from "@/lib/api/controlPlane";

const key = (topic: string) => `kuloko.help.closed.${topic}`;

function readClosed(topic: string): boolean {
  try {
    return window.localStorage.getItem(key(topic)) === "1";
  } catch {
    return false;
  }
}

function writeClosed(topic: string, closed: boolean) {
  try {
    if (closed) window.localStorage.setItem(key(topic), "1");
    else window.localStorage.removeItem(key(topic));
  } catch {
    // storage unavailable: the panel just opens again next time
  }
}

// One read per page load, shared by every panel on the page. A failure
// leaves the starter set's names in the examples: help, never a gate.
let liveLevels: Promise<HelpLevel[] | null> | null = null;
function loadLevels(): Promise<HelpLevel[] | null> {
  if (!liveLevels) {
    liveLevels = getClassifications()
      .then((d) => (Array.isArray(d?.classifications) ? d.classifications : null))
      .catch(() => null)
      .then((v) => {
        if (!v) liveLevels = null; // try again next time
        return v;
      });
  }
  return liveLevels;
}
/** Test hook: forget the cached levels. */
export function resetHelpLevels() {
  liveLevels = null;
}

/** The body: intro, points, and examples for this organisation's kind. */
export function HelpBody({
  topic,
  industry,
  levels
}: {
  topic: HelpTopic;
  industry?: string | null;
  levels?: HelpLevel[] | null;
}) {
  const e = explain(topic, helpContext(industry, levels));
  return (
    <div className="k-help-body">
      <p>{e.intro}</p>
      <ul className="k-help-points">
        {e.points.map((p, i) => (
          <li key={i}>{p}</li>
        ))}
      </ul>
      <p className="k-help-ex-title">{e.exampleTitle}</p>
      <ul className="k-help-examples">
        {e.examples.map((p, i) => (
          <li key={i}>{p}</li>
        ))}
      </ul>
    </div>
  );
}

export function PageHelp({
  topic,
  industry,
  levels: given
}: {
  topic: HelpTopic;
  industry?: string | null;
  /** The page's own level list, when it has one: renames show at once. */
  levels?: HelpLevel[] | null;
}) {
  const profile = useApplianceProfile();
  const [open, setOpen] = useState(true);
  const [levels, setLevels] = useState<HelpLevel[] | null>(null);
  useEffect(() => {
    setOpen(!readClosed(topic));
  }, [topic]);
  useEffect(() => {
    if (given && given.length) return;
    let live = true;
    void loadLevels().then((v) => {
      if (live) setLevels(v);
    });
    return () => {
      live = false;
    };
  }, [given]);
  const ind = industry ?? profile?.industry;
  const shown = given && given.length ? given : levels;
  const title = explain(topic, helpContext(ind, shown)).title;
  return (
    <details
      className="k-help"
      open={open}
      onToggle={(ev) => {
        const isOpen = (ev.currentTarget as HTMLDetailsElement).open;
        setOpen(isOpen);
        writeClosed(topic, !isOpen);
      }}
    >
      <summary>
        <span className="k-help-q" aria-hidden="true">
          ?
        </span>
        {title}
      </summary>
      <HelpBody topic={topic} industry={ind} levels={shown} />
    </details>
  );
}
