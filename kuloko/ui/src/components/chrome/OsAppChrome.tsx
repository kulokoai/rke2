"use client";

import { useMemo, useState, type ReactNode } from "react";
import { OsDock, type OsDockExtra } from "@/components/chrome/OsDock";
import { OsSegmentNav } from "@/components/chrome/OsSegmentNav";
import {
  segmentForPath,
  visibleDockItems,
  visibleSegments,
  type OsSegmentId
} from "@/lib/chrome/navConfig";
import { useApplianceProfile } from "@/lib/applianceProfile";

type OsAppChromeProps = {
  children: ReactNode;
  pathname: string;
  hasPerm: (slug: string) => boolean;
  segment?: OsSegmentId;
  onSegmentChange?: (next: OsSegmentId) => void;
  extraDock?: OsDockExtra;
  account?: ReactNode;
};

export function OsAppChrome({
  children,
  pathname,
  hasPerm,
  segment,
  onSegmentChange,
  extraDock,
  account
}: OsAppChromeProps) {
  const profile = useApplianceProfile(); // WP-AC5F-1: features hide entries
  const segments = useMemo(() => visibleSegments(hasPerm), [hasPerm, profile]);
  const inferred = segmentForPath(pathname);
  const [internalSegment, setInternalSegment] = useState<OsSegmentId>(inferred);
  const active = segment ?? internalSegment;
  const safeActive = segments.includes(active) ? active : (segments[0] ?? "chat");
  const items = visibleDockItems(safeActive, hasPerm);
  const isHome = (pathname.replace(/\/+$/, "") || "/") === "/";

  function changeSegment(next: OsSegmentId) {
    if (next === safeActive) return;
    if (onSegmentChange) onSegmentChange(next);
    else setInternalSegment(next);
  }

  return (
    <div className={isHome ? "k-os-shell k-os-shell--sky" : "k-os-shell"}>
      <header className="k-os-top">
        <div className="k-os-top-end">
          <OsSegmentNav segments={segments} value={safeActive} onChange={changeSegment} />
          {account}
        </div>
      </header>
      <div
        className={safeActive === "admin" ? "k-os-stage k-os-stage--records" : "k-os-stage"}
        key={safeActive}
      >
        {children}
      </div>
      <OsDock
        items={items}
        pathname={pathname}
        extra={safeActive === "chat" ? extraDock : undefined}
      />
    </div>
  );
}
