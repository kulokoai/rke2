/**
 * WP-F1C — the typed client for faces-contract/1. The fixtures below are
 * real responses captured from the contract mock
 * (windows-client/mock-appliance/faces_mock.py), so `tsc` checks the client's
 * types against the shapes the appliance actually sends.
 */

import { afterEach, describe, expect, it, vi } from "vitest";

import { ApiError } from "@/lib/api/controlPlane";
import {
  createFaceProbe,
  createFaceSearch,
  faceCropUrl,
  isFaceNotFound,
  readFaceSearch,
  type FaceProbe,
  type FaceSearchPage
} from "@/lib/api/facesClient";

const PROBE: FaceProbe = {
  probe_id: "prb_c17bccc9ef721de731fac2a4",
  expires_at: "2026-10-26T16:23:07Z",
  image: { width: 480, height: 320 },
  faces: [
    { index: 0, box: { x: 30, y: 80, w: 70, h: 88 }, quality: "ok" },
    { index: 1, box: { x: 150, y: 70, w: 74, h: 92 }, quality: "ok" },
    { index: 2, box: { x: 270, y: 76, w: 72, h: 90 }, quality: "ok" },
    { index: 3, box: { x: 400, y: 120, w: 22, h: 28 }, quality: "low" }
  ]
};

const FACE_PAGE: FaceSearchPage = {
  search_id: "srh_6e34b7fbc724668433a0ee00",
  matched_on: "face",
  model: { id: "mock-drawn-faces", calibration_id: "cal-mock-1" },
  candidates: [
    {
      face_id: "fc_b213709b40e8c2cb22fd",
      rank: 1,
      band: "strong",
      box: { x: 90, y: 120, w: 60, h: 76 },
      landmarks: [[110, 150], [130, 150], [120, 162], [111, 175], [129, 175]],
      quality: "ok",
      faces_in_photo: 2,
      document: {
        filename: "northfield_surveillance_07.png",
        image: { width: 480, height: 360 },
        classification: { code: "L50", rank: 50, display_label: "Restricted" },
        capture: { local: "2026-10-17T08:15:00", source: "operator" },
        compartment: { key: "op-northfield", label: "Operation Northfield" }
      },
      description: {
        text: "rose tattoo on the left side of the neck, round glasses, short dark hair",
        ai_written: true
      },
      reference_label: null,
      crop_url: "/api/faces/points/fc_b213709b40e8c2cb22fd/crop",
      score: 0.9584
    },
    {
      face_id: "fc_5cae3a25867d6f50d8dc",
      rank: 2,
      band: "strong",
      box: { x: 50, y: 60, w: 140, h: 175 },
      landmarks: [[96, 130], [144, 130], [120, 156], [99, 187], [141, 187]],
      quality: "ok",
      faces_in_photo: 1,
      document: {
        filename: "booking_ref_a.png",
        image: { width: 240, height: 300 },
        classification: { code: "L20", rank: 20, display_label: "Internal" },
        capture: null
      },
      description: {
        text: "rose tattoo on the left side of the neck, round glasses, short dark hair",
        ai_written: true
      },
      reference_label: { text: "Example Person A", provenance: "operator", verified: false },
      crop_url: "/api/faces/points/fc_5cae3a25867d6f50d8dc/crop",
      score: 0.9572
    }
  ],
  next_cursor: "YWZ0ZXI6ZmNfNWNhZTNhMjU4NjdkNmY1MGQ4ZGM"
};

const DESCRIPTION_PAGE: FaceSearchPage = {
  search_id: "srh_e8dfa7c22f741fcbf759475a",
  matched_on: "description",
  model: { id: "mock-drawn-faces", calibration_id: "cal-mock-1" },
  candidates: [
    {
      face_id: "fc_0c4c2a5ac322b6b51182",
      rank: 1,
      band: null,
      box: { x: 150, y: 80, w: 72, h: 90 },
      landmarks: [[173, 116], [199, 116], [186, 130], [175, 145], [197, 145]],
      quality: "ok",
      faces_in_photo: 4,
      document: {
        filename: "cctv_0412.png",
        image: { width: 480, height: 360 },
        classification: { code: "L30", rank: 30, display_label: "Sensitive" },
        capture: { local: "2026-10-18T19:42:10", source: "exif", camera: "Elm St gas station" }
      },
      description: {
        text: "rose tattoo on the left side of the neck, round glasses, short dark hair",
        ai_written: true
      },
      reference_label: null,
      crop_url: "/api/faces/points/fc_0c4c2a5ac322b6b51182/crop"
    }
  ],
  next_cursor: "YWZ0ZXI6ZmNfMGM0YzJhNWFjMzIyYjZiNTExODI"
};

type Call = { url: string; init: RequestInit };

function stubFetch(status: number, body: unknown): Call[] {
  const calls: Call[] = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string, init: RequestInit) => {
      calls.push({ url, init });
      return new Response(JSON.stringify(body), {
        status,
        headers: { "Content-Type": "application/json" }
      });
    })
  );
  return calls;
}

afterEach(() => vi.unstubAllGlobals());

describe("faces client: requests", () => {
  it("a probe uploads the picture as multipart `file`, with the CSRF header", async () => {
    const calls = stubFetch(201, PROBE);
    const picture = new Blob([new Uint8Array([0x89, 0x50])], { type: "image/png" });
    const probe = await createFaceProbe(picture, "still.png");
    expect(probe.faces.map((f) => f.index)).toEqual([0, 1, 2, 3]);
    expect(calls[0].url).toBe("/api/faces/probes");
    expect(calls[0].init.method).toBe("POST");
    const headers = new Headers(calls[0].init.headers);
    expect(headers.get("X-Kuloko-CSRF")).toBe("1");
    // multipart: the browser sets the boundary, so no explicit content type
    expect(headers.has("Content-Type")).toBe(false);
    const form = calls[0].init.body as FormData;
    expect((form.get("file") as File).name).toBe("still.png");
  });

  it("a search posts the query with its case number and purpose", async () => {
    const calls = stubFetch(201, FACE_PAGE);
    const page = await createFaceSearch({
      query: { probe_id: PROBE.probe_id, face_index: 1 },
      case_number: "26-4471",
      purpose: "Robbery, Elm St"
    });
    expect(page.candidates[0].band).toBe("strong");
    expect(calls[0].url).toBe("/api/faces/searches");
    expect(JSON.parse(String(calls[0].init.body))).toEqual({
      query: { probe_id: PROBE.probe_id, face_index: 1 },
      case_number: "26-4471",
      purpose: "Robbery, Elm St"
    });
    expect(new Headers(calls[0].init.headers).get("Content-Type")).toBe("application/json");
  });

  it("reading a page passes the opaque cursor through untouched", async () => {
    const calls = stubFetch(200, DESCRIPTION_PAGE);
    await readFaceSearch("srh_e8dfa7c22f741fcbf759475a", FACE_PAGE.next_cursor);
    expect(calls[0].url).toBe(
      "/api/faces/searches/srh_e8dfa7c22f741fcbf759475a?cursor=YWZ0ZXI6ZmNfNWNhZTNhMjU4NjdkNmY1MGQ4ZGM"
    );
    await readFaceSearch("srh_e8dfa7c22f741fcbf759475a");
    expect(calls[1].url).toBe("/api/faces/searches/srh_e8dfa7c22f741fcbf759475a");
  });

  it("a crop URL is the appliance's own crop_url, sized and optionally aligned", () => {
    const url = FACE_PAGE.candidates[0].crop_url;
    expect(faceCropUrl(url)).toBe(`${url}?size=256&aligned=0`);
    expect(faceCropUrl(url, { size: 128, aligned: true })).toBe(`${url}?size=128&aligned=1`);
  });
});

describe("faces client: the contract's rules the UI relies on", () => {
  it("unknown, expired, someone else's and invisible are one 404, recognised as one case", async () => {
    stubFetch(404, { detail: "not found" });
    const error = await readFaceSearch("srh_gone").catch((e: unknown) => e);
    expect(error).toBeInstanceOf(ApiError);
    expect(isFaceNotFound(error)).toBe(true);
    expect(isFaceNotFound(new ApiError(403, "forbidden"))).toBe(false);
    expect(isFaceNotFound(new Error("network"))).toBe(false);
  });

  it("description matches carry no band and no score; face matches carry both", () => {
    expect(DESCRIPTION_PAGE.candidates.every((c) => c.band === null && c.score === undefined)).toBe(true);
    expect(FACE_PAGE.candidates.every((c) => c.band !== null && typeof c.score === "number")).toBe(true);
  });

  it("ranks are contiguous and a compartment appears only when covered", () => {
    expect(FACE_PAGE.candidates.map((c) => c.rank)).toEqual([1, 2]);
    expect(FACE_PAGE.candidates[0].document.compartment?.label).toBe("Operation Northfield");
    expect("compartment" in FACE_PAGE.candidates[1].document).toBe(false);
  });
});
