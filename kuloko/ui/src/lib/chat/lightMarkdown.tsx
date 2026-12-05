import { Fragment, type ReactNode } from "react";

/**
 * The Markdown subset model answers actually use — **bold**, *italic*,
 * `code`, "- " / "1. " lists, "#" headings and pipe tables — rendered as
 * React elements.
 *
 * Deliberately NOT a Markdown library (none is a dependency, and adding one is
 * a decision for the appliance owner) and deliberately never HTML: every
 * piece of model output becomes a text node inside an element we chose, so an
 * answer can format itself but can never inject markup. Anything outside the
 * subset renders as the literal text it is.
 */

// Inline: `code` first (its contents are not formatted), then **bold**, then
// *italic*. Single underscores are NOT italic — filenames like
// quarterly_threat_report.pdf would otherwise be mangled.
const INLINE = /(`[^`\n]+`|\*\*[^*\n]+\*\*|\*[^*\s][^*\n]*\*)/g;

export function renderInline(text: string): ReactNode[] {
  const out: ReactNode[] = [];
  let last = 0;
  let key = 0;
  for (const match of text.matchAll(INLINE)) {
    const token = match[0];
    const at = match.index ?? 0;
    if (at > last) out.push(text.slice(last, at));
    if (token.startsWith("`")) out.push(<code key={key++}>{token.slice(1, -1)}</code>);
    else if (token.startsWith("**")) out.push(<strong key={key++}>{token.slice(2, -2)}</strong>);
    else out.push(<em key={key++}>{token.slice(1, -1)}</em>);
    last = at + token.length;
  }
  if (last < text.length) out.push(text.slice(last));
  return out;
}

const BULLET = /^\s*(?:[-*•])\s+(.*)$/;
const NUMBERED = /^\s*\d+[.)]\s+(.*)$/;
const HEADING = /^\s*#{1,6}\s+(.*)$/;

// CHT-16: GitHub-style tables ("| a | b |" then "|---|---|"), which the flow
// asks the model for. Cells are text nodes through renderInline, like
// everything else here — still never HTML.
const TABLE_SEPARATOR = /^\s*\|?\s*:?-{3,}:?\s*(\|\s*:?-{3,}:?\s*)*\|?\s*$/;

function splitRow(line: string): string[] {
  return line
    .trim()
    .replace(/^\|/, "")
    .replace(/\|$/, "")
    .split("|")
    .map((cell) => cell.trim());
}

function renderTable(lines: string[], key: number): ReactNode {
  const header = splitRow(lines[0]);
  const rows = lines.slice(2).map(splitRow);
  return (
    <div key={key} className="messageTableWrap">
      <table className="messageTable">
        <thead>
          <tr>
            {header.map((cell, i) => (
              <th key={i}>{renderInline(cell)}</th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.map((row, r) => (
            <tr key={r}>
              {header.map((_, c) => (
                <td key={c}>{renderInline(row[c] ?? "")}</td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

type Run = { kind: "bullet" | "numbered" | "heading" | "table" | "text"; lines: string[] };

/**
 * CHT-16: a block may MIX kinds — "Exhibits:" then a list, or a heading then
 * a table — which used to fall back to a plain paragraph showing the raw
 * dashes and pipes. Split it into runs of one kind each.
 */
function splitRuns(lines: string[]): Run[] {
  const runs: Run[] = [];
  let i = 0;
  while (i < lines.length) {
    const line = lines[i];
    if (line.includes("|") && i + 1 < lines.length && TABLE_SEPARATOR.test(lines[i + 1])) {
      const table = [line, lines[i + 1]];
      i += 2;
      while (i < lines.length && lines[i].includes("|")) table.push(lines[i++]);
      runs.push({ kind: "table", lines: table });
      continue;
    }
    const kind: Run["kind"] = BULLET.test(line)
      ? "bullet"
      : NUMBERED.test(line)
        ? "numbered"
        : HEADING.test(line)
          ? "heading"
          : "text";
    const last = runs[runs.length - 1];
    if (last && last.kind === kind && kind !== "heading") last.lines.push(line);
    else runs.push({ kind, lines: [line] });
    i += 1;
  }
  return runs;
}

/** One paragraph block (text between blank lines) -> elements. */
function renderBlock(block: string, key: number): ReactNode {
  const lines = block.split("\n");
  const runs = splitRuns(lines);
  if (runs.length > 1) {
    return (
      <Fragment key={key}>
        {runs.map((run, i) =>
          run.kind === "table" ? renderTable(run.lines, i) : renderBlock(run.lines.join("\n"), i)
        )}
      </Fragment>
    );
  }
  if (runs[0]?.kind === "table") return renderTable(lines, key);

  if (lines.every((l) => BULLET.test(l))) {
    return (
      <ul key={key}>
        {lines.map((l, i) => (
          <li key={i}>{renderInline(l.replace(BULLET, "$1"))}</li>
        ))}
      </ul>
    );
  }
  if (lines.every((l) => NUMBERED.test(l))) {
    return (
      <ol key={key}>
        {lines.map((l, i) => (
          <li key={i}>{renderInline(l.replace(NUMBERED, "$1"))}</li>
        ))}
      </ol>
    );
  }
  if (lines.length === 1 && HEADING.test(lines[0])) {
    return (
      <p key={key} className="messageHeading">
        <strong>{renderInline(lines[0].replace(HEADING, "$1"))}</strong>
      </p>
    );
  }
  // Ordinary paragraph: keep single line breaks as breaks.
  return (
    <p key={key}>
      {lines.map((l, i) => (
        <Fragment key={i}>
          {i > 0 ? <br /> : null}
          {renderInline(l)}
        </Fragment>
      ))}
    </p>
  );
}

export function renderLightMarkdown(text: string): ReactNode[] {
  return text
    .split(/\n{2,}/)
    .map((block) => block.replace(/^\s+|\s+$/g, ""))
    .filter(Boolean)
    .map((block, i) => renderBlock(block, i));
}
