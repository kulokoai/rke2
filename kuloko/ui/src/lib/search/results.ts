/**
 * One search's results: the answer, its photos and its documents (and the faces,
 * from their own search).
 *
 * The photos and the documents are the sources ONE search returned, split by
 * kind, best match first. Nothing here fetches, and every count is only of
 * what is shown (D4).
 *
 * Kept free of imports from photoSearch: tests replace that module, and the
 * split must not disappear with it.
 */

import { dedupeSources } from "@/lib/chat/sources";
import type {
  QuerySource,
  SourceCapture,
  SourceClassification,
  SourceCompartment,
  SourceMediaKind
} from "@/lib/types/query";
import type { PhotoHit } from "@/lib/search/photoSearch";

const PHOTO_FILE = /\.(png|jpe?g|tiff?|bmp|webp|gif|heic|heif)$/i;

export function isPhotoSource(filename: string): boolean {
  return PHOTO_FILE.test(filename);
}

const KIND_BY_EXTENSION: Array<[RegExp, SourceMediaKind]> = [
  [PHOTO_FILE, "image"],
  [/\.pdf$/i, "document_pdf"],
  [/\.(docx?|pptx?|odt|odp|rtf)$/i, "document_office"],
  [/\.(txt|md|html?|eml|msg)$/i, "document_text"],
  [/\.(csv|xlsx?|ods|tsv)$/i, "tabular"],
  [/\.(mp4|mov|avi|mkv|webm|m4v)$/i, "video"],
  [/\.(mp3|wav|m4a|flac|ogg)$/i, "audio"]
];

/**
 * A kind for a source the stream's retrieval frame named without one, so the
 * Documents tab can group it. A guess from the file name, used only for the
 * grouping; never for what is shown or allowed.
 */
export function mediaKindFromName(filename: string): SourceMediaKind | undefined {
  return KIND_BY_EXTENSION.find(([pattern]) => pattern.test(filename))?.[1];
}

function isPhoto(source: QuerySource): boolean {
  return source.mediaKind === "image" || isPhotoSource(source.source);
}

export function photoHitFromSource(source: QuerySource): PhotoHit {
  return {
    source: source.source,
    ...(source.displayName ? { displayName: source.displayName } : {}),
    ...(source.classification ? { classification: source.classification } : {}),
    ...(source.labels?.length ? { labels: source.labels } : {}),
    ...(source.capture ? { capture: source.capture } : {}),
    // A photo is found by the text the vision model wrote about it.
    ...(source.excerpt ? { description: source.excerpt } : {})
  };
}

export interface SplitResult {
  photos: PhotoHit[];
  documents: QuerySource[];
}

/** The appliance's name for a printed face record handed to the answer
 *  (faces.FACE_RECORD_PREFIX). It is shown under Faces, not as a document. */
export const FACE_RECORD_PREFIX = "Face record: ";

export function isFaceRecordSource(source: QuerySource): boolean {
  return source.source.startsWith(FACE_RECORD_PREFIX);
}

/** The photos and the documents among one search's sources, in rank order. */
export function splitResult(sources: QuerySource[] | undefined): SplitResult {
  const photos: PhotoHit[] = [];
  const documents: QuerySource[] = [];
  for (const source of dedupeSources(sources)) {
    if (isFaceRecordSource(source)) continue;
    if (isPhoto(source)) photos.push(photoHitFromSource(source));
    else if (source.mediaKind) documents.push(source);
    else {
      // A video named without a kind was grouped under "Other".
      const kind = mediaKindFromName(source.source);
      documents.push(kind ? { ...source, mediaKind: kind } : source);
    }
  }
  return { photos, documents };
}

/** The retrieval frame of a query stream (queryStreamClient's
 *  ClassificationEvent): every source found, already gated, in rank order. */
export interface RetrievalFrame {
  type: "classification";
  sources?: Record<string, SourceClassification>;
  labels?: Record<string, SourceCompartment[]>; // WP-AC4a: was `compartments`
  captures?: Record<string, SourceCapture>;
  excerpts?: Record<string, { excerpt: string; page: number | null; moment?: number }>;
  // WP-AC2: source identity -> the name people know.
  display_names?: Record<string, string>;
}

/** The sources a retrieval frame names, as the answer will carry them. */
export function sourcesFromFrame(frame: RetrievalFrame): QuerySource[] {
  // Object key order is the server's insertion order: rank order.
  return Object.keys(frame.sources ?? {})
    .filter((source) => !source.startsWith(FACE_RECORD_PREFIX))
    .map((source) => {
    const kind = mediaKindFromName(source);
    const excerpt = frame.excerpts?.[source];
    const shown = frame.display_names?.[source];
    return {
      source,
      ...(shown ? { displayName: shown } : {}),
      ...(kind ? { mediaKind: kind } : {}),
      ...(frame.sources?.[source] ? { classification: frame.sources[source] } : {}),
      ...(frame.labels?.[source]?.length ? { labels: frame.labels[source] } : {}),
      ...(frame.captures?.[source] ? { capture: frame.captures[source] } : {}),
      ...(excerpt?.excerpt ? { excerpt: excerpt.excerpt, page: excerpt.page } : {}),
      ...(typeof excerpt?.moment === "number" ? { moment: excerpt.moment } : {})
    };
  });
}
