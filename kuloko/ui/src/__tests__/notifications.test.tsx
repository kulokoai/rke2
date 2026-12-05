import { beforeEach, describe, expect, it, vi } from "vitest";
import { act, fireEvent, render, screen } from "@testing-library/react";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import {
  MAX_NOTIFICATIONS,
  clearNotifications,
  getNotifications,
  markAllRead,
  notify,
  resetNotificationsForTest,
  updateNotification
} from "@/lib/notifications/store";
import { OsNotifications } from "@/components/chrome/OsNotifications";
import { workstationPrep } from "@/components/upload/workstationPrep";

vi.mock("next/link", () => ({
  default: ({ href, children, ...rest }: React.AnchorHTMLAttributes<HTMLAnchorElement> & { href: string }) => (
    <a href={href} {...rest}>
      {children}
    </a>
  )
}));

const SRC = resolve(__dirname, "..");
const codeOnly = (src: string) =>
  src.replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:])\/\/.*$/gm, "$1");

describe("notification store", () => {
  beforeEach(() => resetNotificationsForTest());

  it("an outcome arriving makes a read entry unread again", () => {
    const id = notify({ source: "upload", tone: "progress", title: "Uploading 2 documents" });
    markAllRead();
    expect(getNotifications()[0].read).toBe(true);
    updateNotification(id, { detail: "1 of 2 finished" });
    expect(getNotifications()[0].read).toBe(true); // progress alone: no nag
    updateNotification(id, { tone: "success", title: "Upload finished" });
    expect(getNotifications()[0].read).toBe(false); // the moment to look
  });

  it("re-posting with the same id updates in place rather than stacking", () => {
    notify({ id: "b1", source: "prep", tone: "progress", title: "Batch 1" });
    notify({ id: "b1", source: "prep", tone: "progress", title: "Batch 1", detail: "2 of 5" });
    expect(getNotifications()).toHaveLength(1);
    expect(getNotifications()[0].detail).toBe("2 of 5");
  });

  it("Clear removes finished entries but never work still in progress", () => {
    notify({ source: "agent", tone: "progress", title: "Researching" });
    notify({ source: "upload", tone: "success", title: "Done" });
    clearNotifications();
    expect(getNotifications().map((n) => n.title)).toEqual(["Researching"]);
  });

  it("links stay inside the app — never a URL off the appliance", () => {
    notify({ source: "system", tone: "info", title: "a", href: "https://example.com/x" });
    notify({ source: "system", tone: "info", title: "b", href: "//example.com/x" });
    notify({ source: "system", tone: "info", title: "c", href: "/documents" });
    expect(getNotifications().map((n) => n.href)).toEqual(["/documents", undefined, undefined]);
  });

  it("is capped, dropping old finished entries first", () => {
    notify({ source: "agent", tone: "progress", title: "still running" });
    for (let i = 0; i < MAX_NOTIFICATIONS + 10; i++) {
      notify({ source: "upload", tone: "success", title: `done ${i}` });
    }
    const all = getNotifications();
    expect(all).toHaveLength(MAX_NOTIFICATIONS);
    expect(all.some((n) => n.title === "still running")).toBe(true);
  });

  it("is memory only — the store module never touches browser storage", () => {
    const src = codeOnly(readFileSync(resolve(SRC, "lib/notifications/store.ts"), "utf8"));
    for (const store of ["localStorage", "sessionStorage", "indexedDB", "document.cookie"]) {
      expect(src).not.toContain(store);
    }
  });
});

describe("the bell", () => {
  beforeEach(() => resetNotificationsForTest());

  it("counts unread, opens a panel with glyph + words, and marks read on open", () => {
    render(<OsNotifications />);
    act(() => {
      notify({ source: "upload", tone: "warning", title: "report.pdf", detail: "No extractable text — this document won't be searchable." });
    });
    const bell = screen.getByRole("button", { name: /Notifications, 1 new/ });
    fireEvent.click(bell);
    expect(screen.getByRole("dialog", { name: "Notifications" })).toBeInTheDocument();
    expect(screen.getByText("report.pdf")).toBeInTheDocument();
    expect(screen.getByText("△")).toBeInTheDocument(); // never colour alone
    expect(getNotifications()[0].read).toBe(true);
  });

  it("an empty bell says what reports there", () => {
    render(<OsNotifications />);
    fireEvent.click(screen.getByRole("button", { name: "Notifications" }));
    expect(screen.getByText(/Uploads, workstation prep, agent runs and your cases report here/)).toBeInTheDocument();
  });
});

describe("Documents screen in the browser is unchanged", () => {
  it("the workstation-prep seam is null in the web UI", () => {
    expect(workstationPrep).toBeNull();
  });

  it("the mode switch and the Prep panel render only when the seam is supplied", () => {
    const src = codeOnly(readFileSync(resolve(SRC, "components/upload/IngestPanel.tsx"), "utf8"));
    expect(src).toContain("canUpload && workstationPrep ? (");
    // Faces import (origin/infra) hides the Prep panel while importing faces;
    // the seam condition — the property this test pins — is unchanged.
    expect(src).toContain("canUpload && workstationPrep && uploadMode === \"prep\" && !importFaces ? (");
    expect(src).toMatch(/workstationPrep \? "prep" : "direct"/);
  });

  it("upload notifications never carry the compartment cue (register item 1)", () => {
    const src = codeOnly(readFileSync(resolve(SRC, "components/upload/IngestPanel.tsx"), "utf8"));
    const effect = src.slice(src.indexOf("const batchRef"), src.indexOf("async function uploadFiles"));
    expect(effect.length).toBeGreaterThan(200); // positive control: found the block
    expect(effect).not.toMatch(/cue|compartment/i);
  });

  it("agent notifications carry the name and status only — never the question or findings", () => {
    const src = codeOnly(readFileSync(resolve(SRC, "lib/notifications/agentRuns.ts"), "utf8"));
    expect(src.length).toBeGreaterThan(200);
    expect(src).not.toMatch(/\.question|\.findings|\.plan\b|brief_classification/);
  });
});
