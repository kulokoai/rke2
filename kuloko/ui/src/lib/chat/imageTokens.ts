import type { AnswerImage } from "@/lib/types/query";

// Token grammar:
//   [IMG-3]         single image  -> ImageBlock
//   [IMG-1,2,3]     comma group   -> ImageCarousel
//   [IMG-1, 2, 3]   tolerate spaces inside the bracket
// Unknown indices and malformed tokens are left in the text untouched so they
// degrade gracefully (the user sees the raw marker rather than nothing).
//
// We deliberately accept `[IMG-1,IMG-2]` as an alternative spelling because
// some models emit the prefix per number. Both spellings collapse to the
// same numeric list.
const TOKEN_RE = /\[IMG-([0-9,\s]+(?:IMG-[0-9,\s]+)*)\]/gi;

export type MessageSegment =
  | { kind: "text"; text: string }
  | { kind: "image"; image: AnswerImage }
  | { kind: "gallery"; images: AnswerImage[] };

/**
 * Split a model answer into renderable segments. Unknown IMG numbers or
 * malformed tokens fall through as plain text so the user never sees a
 * silent disappearance.
 */
export function segmentMessage(
  text: string,
  images: readonly AnswerImage[] | undefined
): MessageSegment[] {
  if (typeof text !== "string" || text.length === 0) return [];
  const byToken = new Map<number, AnswerImage>();
  for (const img of images ?? []) {
    if (img && typeof img.token === "number" && Number.isFinite(img.token)) {
      byToken.set(img.token, img);
    }
  }

  const segments: MessageSegment[] = [];
  let cursor = 0;

  // Reset state on the global regex between calls.
  TOKEN_RE.lastIndex = 0;
  let match: RegExpExecArray | null;
  while ((match = TOKEN_RE.exec(text)) !== null) {
    const start = match.index;
    const end = start + match[0].length;
    const numbers = parseTokenNumbers(match[1]);
    const resolved = numbers
      .map((n) => byToken.get(n))
      .filter((x): x is AnswerImage => Boolean(x));

    // If nothing resolved, leave the literal token in the text stream so the
    // user can still see what the model attempted to cite.
    if (resolved.length === 0) {
      continue;
    }

    if (start > cursor) {
      segments.push({ kind: "text", text: text.slice(cursor, start) });
    }
    if (resolved.length === 1) {
      segments.push({ kind: "image", image: resolved[0] });
    } else {
      segments.push({ kind: "gallery", images: resolved });
    }
    cursor = end;
  }

  if (cursor < text.length) {
    segments.push({ kind: "text", text: text.slice(cursor) });
  }

  return collapseAdjacentText(segments);
}

function parseTokenNumbers(body: string): number[] {
  // Strip any inline "IMG-" prefixes so `[IMG-1,IMG-2]` collapses to `[1, 2]`.
  const cleaned = body.replace(/IMG-/gi, "");
  const out: number[] = [];
  const seen = new Set<number>();
  for (const piece of cleaned.split(",")) {
    const trimmed = piece.trim();
    if (!trimmed) continue;
    const n = Number(trimmed);
    if (!Number.isInteger(n) || n < 0) continue;
    if (seen.has(n)) continue;
    seen.add(n);
    out.push(n);
  }
  return out;
}

function collapseAdjacentText(segments: MessageSegment[]): MessageSegment[] {
  if (segments.length < 2) return segments;
  const out: MessageSegment[] = [];
  for (const seg of segments) {
    const last = out[out.length - 1];
    if (last && last.kind === "text" && seg.kind === "text") {
      out[out.length - 1] = { kind: "text", text: last.text + seg.text };
    } else {
      out.push(seg);
    }
  }
  return out;
}
