"use client";

import type { OsSegmentId } from "@/lib/chrome/navConfig";
import { OS_SEGMENTS } from "@/lib/chrome/navConfig";

type OsSegmentNavProps = {
  segments: OsSegmentId[];
  value: OsSegmentId;
  onChange: (next: OsSegmentId) => void;
};

export function OsSegmentNav({ segments, value, onChange }: OsSegmentNavProps) {
  return (
    <div className="k-os-segment" role="tablist" aria-label="Primary functions">
      {OS_SEGMENTS.filter((segment) => segments.includes(segment.id)).map((segment) => {
        const selected = segment.id === value;
        return (
          <button
            key={segment.id}
            type="button"
            role="tab"
            aria-selected={selected}
            aria-current={selected ? "true" : undefined}
            onClick={() => onChange(segment.id)}
          >
            {segment.label}
          </button>
        );
      })}
    </div>
  );
}
