"use client";

import { useEffect, useState } from "react";

export interface ThinkingStage {
  id: string;
  label: string;
  at: number;
}

interface ThinkingIndicatorProps {
  active: boolean;
  startedAt: number | null;
  stages: ThinkingStage[];
  maxVisible?: number;
}

const DEFAULT_MAX_VISIBLE = 4;

function formatElapsed(ms: number): string {
  const seconds = Math.max(0, Math.floor(ms / 1000));
  if (seconds < 60) return `${seconds}s`;
  const minutes = Math.floor(seconds / 60);
  const remainder = seconds % 60;
  return `${minutes}m ${remainder.toString().padStart(2, "0")}s`;
}

/**
 * Rolling progress display shown between the user message and the eventual
 * assistant response. Updates an elapsed counter every second; renders the
 * latest few stage events with the oldest fading as new ones arrive.
 *
 * Intentionally muted styling so it never reads as part of the formal answer.
 */
export function ThinkingIndicator({
  active,
  startedAt,
  stages,
  maxVisible = DEFAULT_MAX_VISIBLE
}: ThinkingIndicatorProps) {
  const [now, setNow] = useState(() => Date.now());

  useEffect(() => {
    if (!active || startedAt == null) return;
    setNow(Date.now());
    const id = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(id);
  }, [active, startedAt]);

  if (!active) return null;

  const elapsed = startedAt == null ? 0 : Math.max(0, now - startedAt);
  const visible = stages.slice(-maxVisible);

  return (
    <div className="thinkingIndicator" role="status" aria-live="polite">
      <div className="thinkingIndicatorHeader">
        <span className="thinkingIndicatorDots" aria-hidden="true">
          <span />
          <span />
          <span />
        </span>
        <span className="thinkingIndicatorTitle">Thinking</span>
        <span className="thinkingIndicatorElapsed">· {formatElapsed(elapsed)}</span>
      </div>
      {visible.length > 0 ? (
        <ul className="thinkingIndicatorStages">
          {visible.map((stage, index) => {
            const ageRank = visible.length - 1 - index;
            const fadeClass =
              ageRank === 0 ? "fresh" : ageRank === 1 ? "recent" : "stale";
            return (
              <li key={stage.id} className={`thinkingIndicatorStage ${fadeClass}`}>
                {stage.label}
              </li>
            );
          })}
        </ul>
      ) : null}
    </div>
  );
}
