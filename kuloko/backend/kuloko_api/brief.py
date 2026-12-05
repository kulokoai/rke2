"""Phase B / WP-B2 — the cited brief: grounding check + self-contained HTML.

docs/phaseB-research-agent-plan.md (LOCKED), D2/D4.

PURE module by design: stdlib only, no app imports, no I/O, no generation.
The caller (agent.py) gathers everything — findings, the synthesis model's
output, classification chips, freshness badges — and this module only
CHECKS and RENDERS. Purity keeps the read-only import pin trivial: there is
nothing here that could retrieve, write, or leave the box.

The two jobs:
- grounding_check — the MECHANICAL D4 rule: a claim paragraph with no valid
  citation is MOVED to the gaps section, never silently kept. Post-hoc and
  deterministic; the synthesis prompt asks for citations, this enforces it.
- render_html — one self-contained print-friendly document (inline CSS, no
  external assets — must render air-gapped forever): classification banner,
  run metadata incl. the LEGIBLE bounds sentence, findings with [n]
  citations, the "Open questions / could not determine" section, and a
  source list carrying the SAME classification chips and Phase-A freshness
  reasons (verbatim) as chat citations.
"""

from __future__ import annotations

import re
from html import escape

# The ladder's chip colours, mirroring ui chips.ts clearanceChipClass
# (rank -> slate/blue/gold/red). Inlined because the artifact must be
# self-contained; the ladder is install-time fixed at 4 ranks.
_RANK_COLOURS = {0: "#475569", 1: "#1d4ed8", 2: "#b45309", 3: "#b91c1c"}
_FRESH_COLOURS = {"green": "#15803d", "amber": "#b45309", "red": "#b91c1c"}

# ── The comparative/aggregation guardrail (WP-B2 follow-up) ──────────────────
# The R5 boundary: the model reliably STATES retrieved figures but cannot
# reliably rank/compare/sum across them. ONE vocabulary, owned here and
# imported by the planner's backstop — bias toward comparative: a
# false-positive renders as cited figures + a flagged conclusion (safe); a
# false-negative reintroduces the confident-wrong-answer bug.
COMPARATIVE_RE = re.compile(
    r"busiest|quietest|highest|lowest|\bmost\b|fewest|largest|smallest|"
    r"total (?:across|over|for the)|compare|comparison|versus|\bvs\b|"
    r"which (?:day|week|month|year|one)|trend|average|\bmean\b|median|"
    r"sum of|combined|overall total|per day|increase|decrease|more than|"
    r"fewer than|rank", re.IGNORECASE)

# Narrower set for demoting free-text SUMMARY claims: superlatives/ranking
# only (deliberately excludes "total" — a pre-computed total stated verbatim
# in a source is a retrieved fact, not a computation).
_SUPERLATIVE_RE = re.compile(
    r"busiest|quietest|highest|lowest|\bmost\b|fewest|largest|smallest|"
    r"top-ranked|ranked (?:first|last)", re.IGNORECASE)

_CHIP_UNVERIFIED = ('<span class="unverified-chip">&#8776; UNVERIFIED '
                    "COMPARISON &mdash; verify against the figures</span>")


def build_source_registry(findings: list[dict]) -> list[dict]:
    """Ordered dedup of every source the gather step cited: n is the brief's
    citation number, stable across summary/sections/source-list."""
    registry: list[dict] = []
    seen: set[str] = set()
    for f in findings:
        for src in f.get("sources") or []:
            name = src.get("source")
            if not name or name in seen:
                continue
            seen.add(name)
            registry.append({"n": len(registry) + 1, "source": name,
                             "classification": src.get("classification")})
    return registry


def grounding_check(synth: dict, valid_ns: set[int],
                    comparative_questions: list[str] | None = None,
                    comparative_sources: dict[str, list[int]] | None = None,
                    ) -> tuple[list, list, list]:
    """D4, mechanical, plus the comparative backstop (WP-B2 follow-up).

    - Every kept paragraph/figure needs >=1 valid citation number; the rest
      are returned as `moved` for the gaps section.
    - A COMPARATIVE section (model-tagged, vocabulary-matched, or matching a
      plan-tagged comparative sub-question) is STRUCTURALLY constrained: it
      keeps a cited figures list, and at most ONE conclusion — which the
      renderer always flags as an unverified comparison. Bald paragraphs on
      a comparative section fold into the conclusion slot (first) or move
      to gaps; a conclusion with no surviving figures cannot stand and
      moves to gaps. Even a model that ignores the prompt cannot render a
      plain authoritative comparison.
    - Kept SUMMARY paragraphs making superlative/ranking claims are flagged
      `unverified` — the renderer chips them like a conclusion.
    """
    moved: list[str] = []
    cmp_qs = [q.lower() for q in (comparative_questions or [])]

    def _keep(paras) -> list[dict]:
        kept = []
        for p in paras or []:
            if not isinstance(p, dict):
                continue
            paragraph = str(p.get("text") or "").strip()
            if not paragraph:
                continue
            cites = sorted({c for c in (p.get("cites") or [])
                            if isinstance(c, int) and c in valid_ns})
            if cites:
                kept.append({"text": paragraph, "cites": cites})
            else:
                moved.append(paragraph)
        return kept

    def _flag_superlatives(paras: list[dict]) -> list[dict]:
        # Claim-confidence tier: a superlative/ranking CLAIM in free text is
        # a computed comparison wherever it appears — summary or a factual
        # section — and gets the unverified chip. Figures and conclusions
        # have their own structural handling.
        for p in paras:
            if _SUPERLATIVE_RE.search(p["text"]):
                p["unverified"] = True
        return paras

    summary = _flag_superlatives(_keep((synth or {}).get("summary")))

    sections: list[dict] = []
    for s in (synth or {}).get("sections") or []:
        if not isinstance(s, dict):
            continue
        question = str(s.get("question") or "").strip()
        if not question:
            continue
        is_cmp = (
            str(s.get("kind") or "").strip().lower() == "comparative"
            or COMPARATIVE_RE.search(question)
            or any(cq in question.lower() or question.lower() in cq
                   for cq in cmp_qs)
        )
        if not is_cmp:
            paragraphs = _flag_superlatives(_keep(s.get("paragraphs")))
            if paragraphs:
                sections.append({"question": question, "kind": "factual",
                                 "paragraphs": paragraphs})
            continue

        # Figures restate the sub-answer's grounded ENUMERATION, whose
        # gathered sources are known — so an uncited figure is force-
        # attributed to its sub-question's sources (mechanical truth, the
        # same rationale as conclusion attribution) rather than dropped.
        # A figure with neither its own citations nor a resolvable
        # sub-question still moves to gaps.
        sec_ns: list[int] | None = None
        ql = question.lower()
        for cq, ns in (comparative_sources or {}).items():
            if cq in ql or ql in cq:
                sec_ns = sorted(c for c in ns if c in valid_ns) or None
                break
        figures = []
        for p in s.get("figures") or []:
            if not isinstance(p, dict):
                continue
            t = str(p.get("text") or "").strip()
            if not t:
                continue
            cites = sorted({c for c in (p.get("cites") or [])
                            if isinstance(c, int) and c in valid_ns})
            if not cites and sec_ns:
                cites = sec_ns
            if cites:
                figures.append({"text": t, "cites": cites})
            else:
                moved.append(t)
        # Conclusion candidates come RAW, not through _keep: a conclusion is
        # computed FROM the figures, so its attribution is FORCED to the
        # figures' sources — it never stands (or falls) on its own
        # citations. Candidates: the model's conclusion, then any bald
        # paragraphs it put on a comparative section.
        raw_c = s.get("conclusion")
        candidates = [
            p for p in (([raw_c] if isinstance(raw_c, dict) else [])
                        + [p for p in (s.get("paragraphs") or [])
                           if isinstance(p, dict)])
            if str(p.get("text") or "").strip()]
        conclusion = None
        if candidates and figures:
            fig_cites = {c for f in figures for c in f["cites"]}
            own = {c for c in (candidates[0].get("cites") or [])
                   if isinstance(c, int) and c in valid_ns}
            conclusion = {"text": str(candidates[0]["text"]).strip(),
                          "cites": sorted(own | fig_cites),
                          "unverified": True}
            moved.extend(str(p["text"]).strip() for p in candidates[1:])
        else:
            # No citable figures -> NOTHING in this section can stand.
            moved.extend(str(p["text"]).strip() for p in candidates)
        if figures:
            sections.append({"question": question, "kind": "comparative",
                             "figures": figures, "conclusion": conclusion})
    return summary, sections, moved


def cited_ns(summary: list[dict], sections: list[dict]) -> set[int]:
    """Citation numbers actually used by KEPT content — the brief's
    classification derives from these, not from everything gathered."""
    ns = {c for p in summary for c in p["cites"]}
    for s in sections:
        for p in s.get("paragraphs") or []:
            ns |= set(p["cites"])
        for f in s.get("figures") or []:
            ns |= set(f["cites"])
        if s.get("conclusion"):
            ns |= set(s["conclusion"]["cites"])
    return ns


def _chip(code: str | None, rank) -> str:
    colour = _RANK_COLOURS.get(rank if isinstance(rank, int) else -1, "#475569")
    return (f'<span class="chip" style="background:{colour}">'
            f'{escape(code or "UNKNOWN")}</span>')


def _fresh_badge(fresh: dict | None) -> str:
    if not fresh:
        return ""
    colour = _FRESH_COLOURS.get(fresh.get("colour"), "#475569")
    return (f'<span class="fresh"><span class="dot" style="background:{colour}">'
            f'</span>{escape(fresh.get("reason") or "")}</span>')


def _cites_html(cites: list[int]) -> str:
    return "".join(f'<sup><a href="#src-{c}">[{c}]</a></sup>' for c in cites)


def _paras_html(paras: list[dict]) -> str:
    return "".join(
        f"<p>{escape(p['text'])} {_cites_html(p['cites'])}"
        f"{' ' + _CHIP_UNVERIFIED if p.get('unverified') else ''}</p>"
        for p in paras)


def _section_html(s: dict) -> str:
    """Factual: plain cited paragraphs. Comparative: the STRUCTURAL form —
    cited figures list, then (at most) one conclusion that ALWAYS carries
    the Amber unverified-comparison chip. There is no code path that renders
    a comparative conclusion without the chip."""
    out = f"<section><h2>{escape(s['question'])}</h2>"
    if s.get("kind") == "comparative":
        out += '<ul class="cmp-figures">' + "".join(
            f"<li>{escape(f['text'])} {_cites_html(f['cites'])}</li>"
            for f in s["figures"]) + "</ul>"
        if s.get("conclusion"):
            c = s["conclusion"]
            out += (f'<div class="cmp-conclusion">{escape(c["text"])} '
                    f"{_cites_html(c['cites'])} {_CHIP_UNVERIFIED}</div>")
    else:
        out += _paras_html(s["paragraphs"])
    return out + "</section>"


def render_html(meta: dict, summary: list[dict], sections: list[dict],
                gaps: list[str], moved: list[str],
                sources: list[dict]) -> str:
    """The whole artifact. Every dynamic string is escaped; the only markup
    is generated here. meta keys: question, agent_name, run_id, invoker,
    model, effective_code, brief_code, brief_rank, generated_at, status,
    bounds_note."""
    banner_colour = _RANK_COLOURS.get(meta.get("brief_rank"), "#475569")
    partial = meta.get("status") == "partial"

    rows = "".join(
        f'<tr><th>{escape(k)}</th><td>{escape(str(v))}</td></tr>'
        for k, v in (
            ("Agent", meta.get("agent_name")),
            ("Run", meta.get("run_id")),
            ("Run by", meta.get("invoker")),
            ("Effective clearance", meta.get("effective_code")),
            ("Model", meta.get("model")),
            ("Generated", meta.get("generated_at")),
            ("Status", (meta.get("status") or "").upper()),
            ("Coverage", meta.get("bounds_note")),
        ) if v)

    sections_html = "".join(_section_html(s) for s in sections)

    gaps_items = "".join(f"<li>{escape(q)}</li>" for q in gaps)
    moved_items = "".join(f"<li>{escape(t)}</li>" for t in moved)
    gaps_html = ""
    if gaps_items or moved_items:
        gaps_html = '<section class="gaps"><h2>Open questions / could not determine</h2>'
        if gaps_items:
            gaps_html += f"<ul>{gaps_items}</ul>"
        if moved_items:
            gaps_html += ("<h3>Removed by the grounding check (uncited claims)</h3>"
                          f"<ul>{moved_items}</ul>")
        gaps_html += "</section>"

    src_items = "".join(
        f'<li id="src-{s["n"]}">{escape(s["source"])} '
        f'{_chip((s.get("classification") or {}).get("code"), (s.get("classification") or {}).get("rank"))} '
        f'{_fresh_badge(s.get("freshness"))}</li>'
        for s in sources)

    return f"""<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<title>Kuloko research brief — {escape(meta.get("brief_code") or "")}</title>
<style>
body {{ font-family: Georgia, 'Times New Roman', serif; max-width: 52rem;
       margin: 2rem auto; padding: 0 1.5rem; color: #1e293b; line-height: 1.55; }}
.banner {{ border: 3px solid {banner_colour}; color: {banner_colour};
           text-align: center; font-family: Verdana, sans-serif; font-weight: bold;
           letter-spacing: 0.25em; padding: 0.4rem; margin-bottom: 1.5rem; }}
.partial {{ border: 2px solid #b45309; color: #b45309; text-align: center;
            font-family: Verdana, sans-serif; padding: 0.3rem; margin-bottom: 1rem; }}
h1 {{ font-size: 1.5rem; }} h2 {{ font-size: 1.15rem; margin-top: 1.6rem; }}
table {{ border-collapse: collapse; font-size: 0.85rem; margin: 1rem 0; }}
th {{ text-align: left; padding: 0.15rem 0.9rem 0.15rem 0; color: #475569;
      font-family: Verdana, sans-serif; font-weight: normal; white-space: nowrap;
      vertical-align: top; }}
td {{ padding: 0.15rem 0; }}
.chip {{ color: #fff; font-family: Verdana, sans-serif; font-size: 0.7rem;
         padding: 0.1rem 0.45rem; border-radius: 0.6rem; white-space: nowrap; }}
.fresh {{ font-size: 0.8rem; color: #475569; margin-left: 0.4rem; }}
.dot {{ display: inline-block; width: 0.6rem; height: 0.6rem;
        border-radius: 50%; margin-right: 0.3rem; }}
.gaps {{ border-left: 4px solid #b45309; padding-left: 1rem; }}
sup a {{ text-decoration: none; color: #1d4ed8; }}
ol.sources li {{ margin: 0.35rem 0; }}
ul.cmp-figures li {{ margin: 0.2rem 0; }}
.cmp-conclusion {{ border-left: 4px solid #b45309; padding: 0.4rem 0 0.4rem 1rem;
                   margin: 0.6rem 0; }}
/* The unverified-comparison chip: NEVER colour-only — border + glyph +
   text label survive grayscale print and colourblind viewing. Inline-block
   with normal wrapping so it cannot clip past a container edge (the
   citation-chip lesson). */
.unverified-chip {{ display: inline-block; border: 1.5px solid #b45309;
                    color: #92400e; background: #fef3c7;
                    font-family: Verdana, sans-serif; font-size: 0.68rem;
                    font-weight: bold; padding: 0.1rem 0.5rem;
                    border-radius: 0.6rem; vertical-align: middle;
                    print-color-adjust: exact;
                    -webkit-print-color-adjust: exact; }}
.dot {{ print-color-adjust: exact; -webkit-print-color-adjust: exact; }}
.chip {{ print-color-adjust: exact; -webkit-print-color-adjust: exact; }}
@media print {{ body {{ margin: 0.5cm auto; }} .banner {{ break-inside: avoid; }}
                .cmp-conclusion {{ break-inside: avoid; }} }}
</style>
</head>
<body>
<div class="banner">{escape(meta.get("brief_code") or "")}</div>
{'<div class="partial">PARTIAL BRIEF — a run bound was hit; coverage below is incomplete</div>' if partial else ''}
<h1>{escape(meta.get("question") or "")}</h1>
<table>{rows}</table>
{f"<section><h2>Summary</h2>{_paras_html(summary)}</section>" if summary else ""}
{sections_html}
{gaps_html}
<section><h2>Sources</h2><ol class="sources">{src_items}</ol></section>
<div class="banner">{escape(meta.get("brief_code") or "")}</div>
</body>
</html>"""
