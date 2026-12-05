/**
 * What the words of a search ask for — deterministic, and SHOWN before Send
 * (under the search box). No model ever decides.
 *
 * WP-F1P made this a "search type" button; WP-S2 replaced the button with
 * result tabs, so the words now decide only two things: which tab a result
 * opens on, and whether an answer is written at once.
 *
 *   - "photos": words asking to SEE pictures or footage ("photos of", "CCTV").
 *   - "faces" (WP-S4, Tery's call 2026-10-26): a description of a person,
 *     the way a detective gives one — "black man with glasses and a beard".
 *     It also searches the AI-written descriptions of faces (which record
 *     complexion and sex). A question about a person ("where was the man
 *     last seen?") is not a description and stays "ask".
 *   - "ask": everything else; the answer is written at once.
 */

export type Lens = "ask" | "photos" | "faces";

// Words that ask to SEE pictures or footage. A date or time on its own is
// not enough ("what did the Oct 18 report say?" is an ordinary question).
const MEDIA_WORDS =
  /\b(photo|photos|photograph|photographs|picture|pictures|pic|pics|image|images|snapshot|snapshots|video|videos|footage|cctv|dashcam|bodycam|body[- ]cam)\b/i;

// A person...
const PERSON_WORDS =
  /\b(man|men|woman|women|male|males|female|females|person|people|guy|guys|boy|boys|girl|girls|suspect|suspects|teen|teens|teenager|teenagers)\b/i;

// ...described by how they look.
const APPEARANCE_WORDS =
  /\b(beard|bearded|moustache|mustache|goatee|stubble|glasses|spectacles|sunglasses|bald|balding|hair|haired|blond|blonde|brunette|redhead|ponytail|braids|dreadlocks|tattoo|tattoos|tattooed|scar|scars|scarred|freckles|mole|piercing|pierced|complexion|skin|skinned|black|white|asian|hispanic|latino|latina|indigenous|aboriginal|arab|brown|dark|fair|tall|short|heavy|heavyset|slim|thin|young|old|elderly|middle[- ]aged|aged|teenage|[1-9]0s)\b/i;

// A question about someone is not a description of them.
const QUESTION =
  /\?|^\s*(who|what|where|when|why|how|which|whose|did|does|do|is|was|were|are|has|have|had|can|could|should|would|will|summari[sz]e|list|explain|tell|find out)\b/i;

export function isPersonDescription(text: string): boolean {
  return PERSON_WORDS.test(text) && APPEARANCE_WORDS.test(text) && !QUESTION.test(text);
}

export function suggestLens(text: string): Lens {
  if (isPersonDescription(text)) return "faces";
  return MEDIA_WORDS.test(text) ? "photos" : "ask";
}
