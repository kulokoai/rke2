/**
 * Match a trailing "Sources: ..." (or "Source: ...", "Sources - ...") line
 * at the very end of the answer. The leading `(?:\r?\n)+` anchor ensures we
 * only strip when the trailer is preceded by a newline; an inline mention
 * like "The source documents are extensive" mid-paragraph is left alone.
 */
const SOURCES_TRAILER = /(?:\r?\n)+[ \t]*sources?\s*[:\-\u2013\u2014][^\n\r]*\s*$/i;

/**
 * Match the opaque "<used>filename1,filename2</used>" control tag that the
 * 14b prompt asks the model to emit so Node-RED can attribute only the
 * filenames the model actually relied on. Node-RED strips this server-side;
 * this regex is the BFF safety net for the case where the operator has not
 * yet re-imported the updated flows.json.
 */
const USED_TAG = /\s*<used>[^<]*?<\/used>\s*$/i;

/**
 * Remove a trailing "Sources: ..." line that the Node-RED prompt sometimes
 * appends. Only invoked when the BFF already has a non-empty enriched
 * sources array, so we never strip user text that happens to discuss
 * sources mid-paragraph.
 */
export function stripSourcesTrailer(answer: unknown, hasSources: boolean): string {
  if (typeof answer !== "string" || !answer) return typeof answer === "string" ? answer : "";
  if (!hasSources) return answer;
  return answer.replace(SOURCES_TRAILER, "").trimEnd();
}

/**
 * Remove a trailing "<used>...</used>" control tag from the model's answer.
 * Always safe to call: the tag is a machine-only marker and should never
 * appear in user-visible text, so this strip is not gated on hasSources.
 */
export function stripUsedTag(answer: unknown): string {
  if (typeof answer !== "string" || !answer) return typeof answer === "string" ? answer : "";
  return answer.replace(USED_TAG, "").trimEnd();
}

/**
 * Apply all answer-cleanup passes in the canonical order: strip the
 * machine-only <used> control tag first, then (if we have enriched
 * sources) strip a redundant "Sources: ..." trailer.
 */
export function cleanupAnswer(answer: unknown, hasSources: boolean): string {
  const stripped = stripUsedTag(answer);
  return stripSourcesTrailer(stripped, hasSources);
}
