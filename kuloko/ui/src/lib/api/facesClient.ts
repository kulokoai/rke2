/**
 * WP-F1C — typed client for faces-contract/1
 * (docs/Kuloko_Faces_API_Contract_PROPOSED.md).
 *
 * The UI depends on THIS file and the contract, never on how the appliance
 * produces faces. Nothing here knows an embedding size, a distance metric or
 * a score scale: a face model swap changes `model.id` and the calibration,
 * not this file.
 *
 * Everything goes through cp(): the CSRF header, the one global sign-in path
 * on 401, and ApiError for the rest. Images (crops, the source photo) are
 * loaded with useApplianceImage, never <img src>, so they work in the
 * desktop app too.
 */

import { ApiError, cp } from "@/lib/api/controlPlane";
import type { SourceCapture, SourceClassification, SourceCompartment } from "@/lib/types/query";

export const FACES_CONTRACT = "faces-contract/1";

/** Pixels in the image as displayed (EXIF orientation applied), origin top-left. */
export interface FaceBox {
  x: number;
  y: number;
  w: number;
  h: number;
}

export interface ImageSize {
  width: number;
  height: number;
}

/** "low": too small, blurred or angled. The UI draws it dashed, "Low detail". */
export type FaceQuality = "ok" | "low";

/** Calibrated on the appliance. null = uncalibrated, and always null for description matches. */
export type FaceBand = "strong" | "possible" | "weak";

export interface ProbeFace {
  /** Position left to right; what the user picks with keys 1-9. */
  index: number;
  box: FaceBox;
  quality: FaceQuality;
}

export interface FaceProbe {
  probe_id: string;
  expires_at: string;
  image: ImageSize;
  faces: ProbeFace[];
}

export type FaceQuery =
  | { probe_id: string; face_index: number }
  | { probe_id: string; box: FaceBox }
  | { face_id: string }
  | { description: string };

export interface FaceSearchRequest {
  query: FaceQuery;
  case_number: string;
  purpose: string;
  /** 1-50; the appliance defaults to 20. */
  page_size?: number;
}

export interface FaceCandidate {
  face_id: string;
  /** 1-based among what THIS caller can see at THIS read. Never has gaps. */
  rank: number;
  band: FaceBand | null;
  /** Face matches only. Raw and "not a probability": Inspector only. */
  score?: number;
  box: FaceBox;
  landmarks: Array<[number, number]> | null;
  quality: FaceQuality;
  faces_in_photo: number;
  document: {
    /** Also the key for documentInlineUrl(): the full photo, same gate. */
    filename: string;
    image: ImageSize;
    classification: SourceClassification;
    /** Present only when the caller covers it (D4). */
    compartment?: SourceCompartment;
    capture: SourceCapture | null;
  };
  description: { text: string; ai_written: true } | null;
  reference_label: {
    text: string;
    provenance: "filename" | "operator";
    verified: false;
  } | null;
  crop_url: string;
}

export interface FaceSearchPage {
  search_id: string;
  /** Never both in one search; the UI labels each block by this. */
  matched_on: "face" | "description";
  model: { id: string; calibration_id: string | null };
  candidates: FaceCandidate[];
  next_cursor: string | null;
}

/** Find the faces in a picture (detect only; embeddings stay on the appliance). */
export function createFaceProbe(image: Blob, filename = "probe"): Promise<FaceProbe> {
  const form = new FormData();
  form.append("file", image, filename);
  return cp<FaceProbe>("/api/faces/probes", { method: "POST", rawBody: form });
}

export function createFaceSearch(request: FaceSearchRequest): Promise<FaceSearchPage> {
  return cp<FaceSearchPage>("/api/faces/searches", {
    method: "POST",
    body: JSON.stringify(request)
  });
}

/** A page of an existing search, visibility re-checked by the appliance. */
export function readFaceSearch(searchId: string, cursor?: string | null): Promise<FaceSearchPage> {
  const path = `/api/faces/searches/${encodeURIComponent(searchId)}`;
  return cp<FaceSearchPage>(cursor ? `${path}?cursor=${encodeURIComponent(cursor)}` : path);
}

export type FaceCropSize = 64 | 128 | 256 | 512;

/** The candidate's own crop_url (the appliance's to give), sized and optionally eye-aligned. */
export function faceCropUrl(
  cropUrl: string,
  { size = 256, aligned = false }: { size?: FaceCropSize; aligned?: boolean } = {}
): string {
  const sep = cropUrl.includes("?") ? "&" : "?";
  return `${cropUrl}${sep}size=${size}&aligned=${aligned ? 1 : 0}`;
}

/**
 * Unknown, expired, someone else's or not visible: the appliance answers all
 * of them with one 404, and the UI must show them all the same way.
 */
export function isFaceNotFound(error: unknown): boolean {
  return error instanceof ApiError && error.status === 404;
}
