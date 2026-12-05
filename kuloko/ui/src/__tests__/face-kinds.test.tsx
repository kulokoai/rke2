/**
 * Official mugshots and unknown faces share the face store but are never
 * shown as one another (2026-11-06): mugshots first under their own heading,
 * unknown faces under theirs, each naming where it was found.
 */
import { render, screen, within } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

vi.mock("@/components/media/EvidenceImage", () => ({
  EvidenceImage: ({ alt }: { alt: string }) => <span>{alt}</span>
}));

import { FaceResults } from "@/components/search/FaceResults";
import { isMugshot, mugshotsFirst, type FaceMatch } from "@/lib/search/liveFaceSearch";

const base = { score: 0.7, description: "a man", classification: "Internal", image_url: "/api/faces/images/x" };
const UNKNOWN: FaceMatch = { ...base, id: "u", source: "scene.jpg", media_kind: "image", mugshot: false };
const VIDEO: FaceMatch = { ...base, id: "v", source: "cctv.mp4", media_kind: "video", offset_s: 3, mugshot: false };
const MUGSHOT: FaceMatch = { ...base, id: "m", source: "Doe_Jane.jpg", tombstone: "NAME: Jane Doe", mugshot: true };

describe("mugshot or unknown face", () => {
  it("reads the flag, and an older answer without it by its kind", () => {
    expect([MUGSHOT, UNKNOWN, VIDEO].map(isMugshot)).toEqual([true, false, false]);
    expect(isMugshot({ ...MUGSHOT, mugshot: undefined })).toBe(true);
    expect(isMugshot({ ...UNKNOWN, mugshot: undefined })).toBe(false);
    expect(mugshotsFirst([UNKNOWN, MUGSHOT, VIDEO]).map((f) => f.id)).toEqual(["m", "u", "v"]);
  });

  it("the Faces tab shows two headed groups, mugshots first, never mixed", () => {
    render(<FaceResults state={{ status: "done", matches: [UNKNOWN, MUGSHOT, VIDEO] }} />);
    const groups = screen.getAllByRole("region");
    expect(groups.map((g) => g.getAttribute("aria-label"))).toEqual(["Official mugshots", "Unknown faces"]);
    const mugshots = within(groups[0]);
    expect(mugshots.getByText("NAME: Jane Doe")).toBeInTheDocument();
    expect(mugshots.queryByText(/Found in/)).toBeNull();
    const unknown = within(groups[1]);
    expect(unknown.getByText("Found in scene.jpg")).toBeInTheDocument();
    expect(unknown.getByText("Found in cctv.mp4")).toBeInTheDocument();
    expect(unknown.queryByText(/Jane Doe/)).toBeNull();
  });

  it("only unknown faces: no mugshot heading at all", () => {
    render(<FaceResults state={{ status: "done", matches: [UNKNOWN] }} />);
    expect(screen.getAllByRole("region").map((g) => g.getAttribute("aria-label"))).toEqual(["Unknown faces"]);
  });
});
