export interface PromptToken {
  key: string;
  placeholder: string;
}

// {curly} tokens — the wireframe's syntax, matched by the server's
// tokenKeys extraction (routers/prompts.py _TOKEN_RE). Was [square] in the
// next-auth-era library; aligned in WP2b.
const TOKEN_REGEX = /\{([A-Za-z][A-Za-z0-9_]{0,62})\}/g;

function normalizeTokenKey(raw: string) {
  return raw.trim().toLowerCase().replace(/\s+/g, "_");
}

export function extractPromptTokens(template: string): PromptToken[] {
  const seen = new Set<string>();
  const tokens: PromptToken[] = [];
  for (const match of template.matchAll(TOKEN_REGEX)) {
    const raw = match[1]?.trim();
    if (!raw) continue;
    const key = normalizeTokenKey(raw);
    if (!key || seen.has(key)) continue;
    seen.add(key);
    tokens.push({ key, placeholder: raw });
  }
  return tokens;
}

export type PromptChunk =
  | { type: "text"; value: string }
  | { type: "token"; raw: string; key: string };

// Split a template into text/token chunks for preview rendering — the ONE
// tokenizer, shared with extract/render so the preview can never disagree
// with what renderPromptTemplate substitutes.
export function chunkPromptTemplate(template: string): PromptChunk[] {
  const chunks: PromptChunk[] = [];
  let cursor = 0;
  for (const match of template.matchAll(TOKEN_REGEX)) {
    const start = match.index ?? 0;
    if (start > cursor) {
      chunks.push({ type: "text", value: template.slice(cursor, start) });
    }
    const raw = match[1] ?? "";
    chunks.push({ type: "token", raw, key: normalizeTokenKey(raw) });
    cursor = start + match[0].length;
  }
  if (cursor < template.length) {
    chunks.push({ type: "text", value: template.slice(cursor) });
  }
  return chunks;
}

export function renderPromptTemplate(template: string, values: Record<string, string>) {
  return template.replace(TOKEN_REGEX, (_, rawToken: string) => {
    const key = normalizeTokenKey(rawToken);
    const value = values[key];
    return value === undefined ? `{${rawToken}}` : value;
  });
}

export function normalizeTagLabel(label: string) {
  return label.trim().replace(/\s+/g, " ");
}

export function normalizeTagKey(label: string) {
  return normalizeTagLabel(label).toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/(^-|-$)/g, "");
}
