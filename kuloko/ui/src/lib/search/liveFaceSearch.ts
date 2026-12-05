/**
 * WP-S4 / WP-F1F — the appliance's live face search (`POST /api/faces/search`),
 * the endpoint the Face search screen uses: query.run, the caller's clearance
 * and compartments applied on the appliance, and a `face.search` audit row
 * (with a hash of the words or of the photo, never the words or the photo).
 *
 *   - Words (JSON `{query}`): matched against the AI-written descriptions of
 *     faces.
 *   - A photo (multipart `file`): its face compared with the faces on file by
 *     the appliance's face model. The photo is sent for this search only; the
 *     appliance does not keep it.
 *
 * faces-contract/1 (lib/api/facesClient.ts) replaces this once the appliance
 * implements it (picking one face of several, case number and purpose); the
 * Faces results read only the fields below.
 */

import { cp } from "@/lib/api/controlPlane";

export interface FaceMatch {
  id: string;
  /** Similarity, not a probability; not shown. */
  score: number | null;
  /** The photo the face is in (its identity: links and keys). */
  source: string;
  /** WP-AC2: that photo by the name people know. */
  display_name?: string;
  /** The AI-written description of the face. */
  description: string;
  /** Printed record read off the photo. A label, never an identity. */
  tombstone?: string;
  /** From the printed record, or from an older file name. Never an identity. */
  name?: string;
  classification: string;
  /** The face's photo, through the appliance's own gate. */
  image_url: string;
  /** "name": the words named this person in the printed record. */
  matched_on?: "name";
  /** Where the face is in its photo, in pixels, for the viewer's outline. */
  box?: { x_min: number; y_min: number; x_max: number; y_max: number } | null;
  /** A face found in a document: in a video (`source`, at `offset_s`
   *  seconds) or an uploaded image. Absent on an official mugshot. */
  media_kind?: "video" | "image";
  offset_s?: number | null;
  /** True: an official mugshot. False: an unknown face found in a document. */
  mugshot?: boolean;
}

/** An official mugshot (uploaded as one), as against an unknown face found
 *  in another upload. The two are always shown apart. */
export function isMugshot(face: FaceMatch): boolean {
  return face.mugshot ?? !face.media_kind;
}

/** Official mugshots first, then unknown faces; each keeps the appliance's order. */
export function mugshotsFirst(faces: FaceMatch[]): FaceMatch[] {
  return [...faces.filter(isMugshot), ...faces.filter((f) => !isMugshot(f))];
}

type LiveResponse = { mode: string; matches?: FaceMatch[] };

export async function searchFacesByText(query: string): Promise<FaceMatch[]> {
  const res = await cp<LiveResponse>("/api/faces/search", {
    method: "POST",
    body: JSON.stringify({ query })
  });
  return Array.isArray(res.matches) ? res.matches : [];
}

/** The photo types the appliance's face search reads. */
export const FACE_PHOTO_TYPES = ["image/jpeg", "image/png", "image/webp", "image/gif", "image/bmp"];

export function isFacePhoto(file: File): boolean {
  return FACE_PHOTO_TYPES.includes(file.type);
}

export async function searchFacesByPhoto(photo: File): Promise<FaceMatch[]> {
  const form = new FormData();
  form.append("file", photo, photo.name || "face-photo.png");
  const res = await cp<LiveResponse>("/api/faces/search", { method: "POST", rawBody: form });
  return Array.isArray(res.matches) ? res.matches : [];
}
