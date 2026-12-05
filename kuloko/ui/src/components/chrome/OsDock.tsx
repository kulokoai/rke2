"use client";

import { termedLabel } from "@/lib/chrome/navConfig";
import { useTerms } from "@/lib/terms";
import { useMemo, useState, type MouseEvent } from "react";
import Link from "next/link";
import {
  BookOpen,
  Bot,
  ClipboardList,
  Cpu,
  Database,
  Folder,
  Briefcase,
  Building2,
  Gauge,
  History,
  KeyRound,
  ListChecks,
  Home,
  Layers,
  MessageSquare,
  Plus,
  Plug,
  ScrollText,
  Shield,
  Users,
  Workflow,
  type LucideIcon
} from "lucide-react";
import type { OsDockItem } from "@/lib/chrome/navConfig";
import { dockHoverIndexFromY, dockMagnify, dockNamedIndex } from "@/lib/chrome/dockMagnify";

export const DOCK_ICONS: Record<string, LucideIcon> = {
  home: Home,
  chat: MessageSquare,
  history: History,
  prompts: BookOpen,
  documents: Folder,
  inventory: ClipboardList,
  data: Database,
  appliance: Gauge,
  agents: Bot,
  workflows: Workflow,
  users: Users,
  groups: Shield,
  compartments: Layers,
  cases: Briefcase,
  casetypes: ListChecks,
  custodian: KeyRound,
  organisation: Building2,
  models: Cpu,
  connections: Plug,
  audit: ScrollText
};

export type OsDockExtra = {
  label: string;
  onClick: () => void;
};

type OsDockProps = {
  items: OsDockItem[];
  pathname: string;
  extra?: OsDockExtra;
};

type DockEntry =
  | { key: string; label: string; kind: "extra"; onClick: () => void }
  | { key: string; label: string; kind: "app"; item: OsDockItem };

export function OsDock({ items, pathname, extra }: OsDockProps) {
  const path = pathname.replace(/\/+$/, "") || "/";
  const [hoverIndex, setHoverIndex] = useState<number | null>(null);
  const w = useTerms();
  const entries = useMemo<DockEntry[]>(() => {
    const next: DockEntry[] = [];
    if (extra) {
      next.push({ key: "new-chat", label: extra.label, kind: "extra", onClick: extra.onClick });
    }
    for (const item of items) {
      next.push({ key: item.id, label: termedLabel(item, w), kind: "app", item });
    }
    return next;
  }, [extra, items, w]);

  const named = dockNamedIndex(hoverIndex);

  function onMove(event: MouseEvent<HTMLElement>) {
    const top = event.currentTarget.getBoundingClientRect().top;
    setHoverIndex(dockHoverIndexFromY(event.clientY, top, entries.length));
  }

  return (
    <nav
      className="k-os-dock"
      aria-label="Apps"
      onMouseMove={onMove}
      onMouseLeave={() => setHoverIndex(null)}
    >
      {entries.map((entry, index) => {
        const scale = dockMagnify(index, hoverIndex);
        const namedHere = named === index;
        const style = {
          ["--k-os-dock-scale" as string]: String(scale),
          ["--k-os-dock-z" as string]: String(Math.round((scale - 1) * 100))
        };
        if (entry.kind === "extra") {
          return (
            <div
              key={entry.key}
              className={namedHere ? "k-os-dock-item is-named" : "k-os-dock-item"}
              style={style}
            >
              <button
                type="button"
                className="k-os-dock-btn"
                aria-label={entry.label}
                onClick={entry.onClick}
              >
                <Plus aria-hidden="true" />
              </button>
              <span className="k-os-dock-label" aria-hidden="true">
                {entry.label}
              </span>
            </div>
          );
        }
        const Icon = DOCK_ICONS[entry.item.id] ?? Home;
        const current =
          entry.item.href === "/"
            ? path === "/"
            : path === entry.item.href || path.startsWith(`${entry.item.href}/`);
        return (
          <div
            key={entry.key}
            className={namedHere ? "k-os-dock-item is-named" : "k-os-dock-item"}
            style={style}
          >
            <Link
              href={entry.item.href}
              aria-label={entry.label}
              aria-current={current ? "page" : undefined}
            >
              <Icon aria-hidden="true" />
            </Link>
            <span className="k-os-dock-label" aria-hidden="true">
              {entry.label}
            </span>
          </div>
        );
      })}
    </nav>
  );
}
