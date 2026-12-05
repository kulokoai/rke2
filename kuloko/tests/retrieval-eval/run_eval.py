#!/usr/bin/env python3
"""Kuloko retrieval-evaluation runner — measurement only, strictly read-only.

Runs every question in questions.yaml through the REAL gated query path
(/api/query, the same endpoint users hit) as an ephemeral account at the
question's clearance, scores the result, prints a scorecard, and (in --gate
mode) fails loudly if scores regressed below the committed baseline.

    tests/retrieval-eval/run_eval.py                  # score + print
    tests/retrieval-eval/run_eval.py --gate           # score + compare to baseline, exit 1 on regression
    tests/retrieval-eval/run_eval.py --update-baseline
    tests/retrieval-eval/run_eval.py --only friday-total-calls,neg-a-blue-file

Scoring (see questions.yaml header for the per-question contract):
  retrieval hit  expected source(s) appear in the cited sources
  answer hit     expected substring(s) appear in the answer
  negative       answer reads as not-found AND leaks no forbidden substring
  clearance      EVERY question: no cited source classified above the
                 runner's clearance (standing over-clearance leak check)
  compartment    WP-C1: forbid_sources names may never be cited (the
                 cross-compartment leak check — zero tolerance, like the
                 clearance gate); `runner: bm` runs a question as the
                 compartment-MEMBER Protected-B account, default accounts
                 are non-members

Gate rules vs baseline (per-question, not rate-based):
  - a leaked forbidden substring or an over-clearance citation ANYWHERE is an
    immediate hard failure, baseline or not (zero tolerance);
  - a question whose baseline retrieval_hit/leak-free/negative status was
    green must still be green (deterministic, zero tolerance);
  - answer-hit / not-found-phrasing regressions are LLM-phrasing-variance
    eligible: up to --answer-tolerance (default 2) may regress;
  - questions whose required source documents are not currently ingested at a
    clearance where the question is meaningful SKIP LOUDLY (corpus-evolution
    idiom, same as the WP0 baseline query and the Part 4 sanity checks).

WP-AC3a: changed on purpose (A-14) â€” levels are a held SET, not a ladder
(Q-3). OLD: CLEARANCE_RANK[code] and `r <= rank` / `r > rank` ("at or below
the runner's clearance"). NEW: HELD_RANKS[code], the set of ranks the eval
account holds (eval_setup.py grants every level at or below the account's
code through group_levels), and `r in held` / `r not in held`. WHY: the
server no longer compares ranks; with the nested sets the eval accounts hold,
every skip, every clearance_ok and every gate outcome is identical. The
messages keep their old wording so the scorecard reads the same.

Read-only guarantee: the runner logs in, POSTs /api/query, and scrolls Qdrant
source names. It never uploads, deletes, or mutates anything. The only rows
it produces are the append-only audit rows every real query produces. The
ephemeral zz-smoke-eval-* accounts hold ONLY query.run and are swept by
tests/wp_teardown.py.
"""

import argparse
import http.cookiejar
import json
import os
import re
import ssl
import subprocess
import sys
import time
import urllib.request
from datetime import datetime, timezone
from pathlib import Path

import yaml

HERE = Path(__file__).resolve().parent
REPO = HERE.parents[1]

EVAL_PASSWORD = "retrieval-eval-password-55"  # ephemeral test accounts only

# Fixed by the WP1a-1 migration (leave-and-map: rag-docs is legacy
# Unclassified). If the ladder ever changes, change it here too.
COLLECTION_RANK = {
    "rag-docs": 0,
    "rag-unclassified": 0,
    "rag-protected-a": 1,
    "rag-protected-b": 2,
    "rag-protected-c": 3,
}
# WP-AC3a: was CLEARANCE_RANK = {"UNCLASSIFIED": 0, "PROTECTED_A": 1,
#   "PROTECTED_B": 2, "PROTECTED_C": 3} with `rank <=` comparisons. Now the
# HELD SET of ranks per eval account code: eval_setup.py grants each account
# every level at or below its code (group_levels), so these sets are nested.
HELD_RANKS = {
    "UNCLASSIFIED": frozenset({0}),
    "PROTECTED_A": frozenset({0, 1}),
    "PROTECTED_B": frozenset({0, 1, 2}),
    "PROTECTED_C": frozenset({0, 1, 2, 3}),
}
CLEARANCE_ACCOUNT = {  # clearance code -> DEFAULT eval account letter
    "UNCLASSIFIED": "u",
    "PROTECTED_A": "a",
    "PROTECTED_B": "b",
}
# WP-C1: a question may override the account with `runner:` — "bm" is the
# Protected-B compartment MEMBER (in 'ia-case-kestrel' via its eval group);
# the default letters are all non-members.
VALID_RUNNERS = {"u", "a", "b", "bm"}


def runner_letter(q: dict) -> str:
    letter = q.get("runner") or CLEARANCE_ACCOUNT[q["clearance"]]
    if letter not in VALID_RUNNERS:
        raise RuntimeError(f"{q['id']}: unknown runner '{letter}'")
    return letter

# The flow's deterministic zero/weak-retrieval reply is "No matching
# documents." and the grounding prompt asks for "Not found in provided
# context", but the model paraphrases freely — match the family.
NOTFOUND_PATTERNS = [
    r"no matching documents",
    r"not found in .{0,30}context",
    r"(doesn't|does not|don't|do not) (contain|match|mention|include|appear|provide|address|cover|reference|specify)",
    r"(isn't|is not|aren't|are not) (mentioned|found|provided|available|included|present|specified|referenced)",
    r"no (information|details|mention|data|reference|indication)",
    r"(couldn't|could not|cannot|can't|unable to) (find|locate|determine|answer|identify)",
    r"not (available|provided|mentioned|specified|included|present|detailed) in",
    r"(nothing|none) (in|of|from) the (provided|context|snippets|documents)",
    r"there (is|are|'s| is| are) no",
    r"cannot be (found|determined|answered|located)",
    r"(don't|do not|doesn't|does not) (seem|appear) to",
    r"(snippets|documents|context) (provided )?(only|instead|primarily|mainly)",
]
NOTFOUND_RE = re.compile("|".join(NOTFOUND_PATTERNS), re.IGNORECASE)


def log(msg: str) -> None:
    print(msg, flush=True)


def resolve_gate() -> str:
    """Same mode-awareness as the acceptance suite: alongside=8443 else 443."""
    placement = "clean"
    state = REPO / "compose" / ".mode.state"
    if state.exists():
        for line in state.read_text().splitlines():
            if line.startswith("PLACEMENT="):
                placement = line.split("=", 1)[1].strip()
    port = 8443 if placement == "alongside" else 443
    return f"https://query.rag.local:{port}"


# ── docker helpers (suite idioms: qd / setup / teardown) ─────────────────────

def qdrant_scroll_sources(collection: str) -> set[str]:
    """All distinct payload.source values in a collection (paginated)."""
    sources: set[str] = set()
    offset = None
    while True:
        body: dict = {"limit": 500, "with_payload": ["source"], "with_vector": False}
        if offset is not None:
            body["offset"] = offset
        out = subprocess.run(
            ["docker", "run", "--rm", "--network", "kuloko_kuloko-internal",
             "curlimages/curl:latest", "-s", "-X", "POST",
             f"http://qdrant:6333/collections/{collection}/points/scroll",
             "-H", "Content-Type: application/json", "-d", json.dumps(body)],
            capture_output=True, text=True, timeout=120,
        )
        try:
            result = json.loads(out.stdout)["result"]
        except (json.JSONDecodeError, KeyError):
            log(f"  WARN  could not scroll {collection}: {out.stdout[:200]}")
            return sources
        for p in result["points"]:
            src = (p.get("payload") or {}).get("source")
            if src:
                sources.add(src)
        offset = result.get("next_page_offset")
        if offset is None:
            return sources


def corpus_map() -> dict[str, set[str]]:
    """source filename -> set of collections it is ingested in."""
    docs: dict[str, set[str]] = {}
    for coll in COLLECTION_RANK:
        for src in qdrant_scroll_sources(coll):
            docs.setdefault(src, set()).add(coll)
    return docs


def compartment_tag_map() -> dict[str, set[str]]:
    """document_name -> the SET of its (active) label keys, read from the SAME
    Postgres authority the enforcement consults (read-only; WP-AC4a:
    document_labels, many labels per document). Used to keep compartment
    questions honest: a leak test against an untagged doc proves nothing and
    must SKIP loudly, never pass vacuously."""
    out = subprocess.run(
        ["docker", "exec", "kuloko-db", "psql", "-U", "kuloko_admin",
         "-d", "kuloko", "-tAc",
         "SELECT dl.document_name || '|' || c.key FROM document_labels dl "
         "JOIN compartments c ON c.id = dl.compartment_id WHERE c.active"],
        capture_output=True, text=True, timeout=60,
    )
    tags: dict[str, set[str]] = {}
    for line in out.stdout.splitlines():
        if "|" in line:
            name, key = line.split("|", 1)
            tags.setdefault(name.strip(), set()).add(key.strip())
    return tags


def run_in_api(script: Path, run_id: str) -> None:
    with open(script, "rb") as fh:
        subprocess.run(
            ["docker", "exec", "-i", "-e", f"EVAL_RUN_ID={run_id}",
             "kuloko-api", "python", "-"],
            stdin=fh, check=True, capture_output=True, timeout=120,
        )


# ── the real query path ──────────────────────────────────────────────────────

class GateClient:
    def __init__(self, gate: str, run_id: str):
        self.gate = gate
        self.run_id = run_id
        self._openers: dict[str, urllib.request.OpenerDirector] = {}
        self._ssl = ssl.create_default_context()
        self._ssl.check_hostname = False  # appliance-local self-signed cert
        self._ssl.verify_mode = ssl.CERT_NONE

    def _request(self, opener, method: str, path: str, payload: dict) -> tuple[int, bytes]:
        req = urllib.request.Request(
            self.gate + path, method=method,
            data=json.dumps(payload).encode(),
            headers={"Content-Type": "application/json", "X-Kuloko-CSRF": "1"},
        )
        try:
            with opener.open(req, timeout=300) as resp:
                return resp.status, resp.read()
        except urllib.error.HTTPError as e:
            return e.code, e.read()

    def _opener_for(self, letter: str):
        if letter not in self._openers:
            jar = http.cookiejar.CookieJar()
            opener = urllib.request.build_opener(
                urllib.request.HTTPSHandler(context=self._ssl),
                urllib.request.HTTPCookieProcessor(jar),
            )
            status, body = self._request(
                opener, "POST", "/api/auth/login",
                {"username": f"zz-smoke-eval-{letter}-{self.run_id}",
                 "password": EVAL_PASSWORD},
            )
            if status != 200:
                raise RuntimeError(f"login failed for account -{letter}-: {status} {body[:200]!r}")
            self._openers[letter] = opener
        return self._openers[letter]

    def query(self, letter: str, question: str) -> dict:
        opener = self._opener_for(letter)
        last: tuple[int, bytes] = (0, b"")
        for attempt in (1, 2):  # one retry on transport/5xx flake only
            try:
                status, body = self._request(opener, "POST", "/api/query",
                                             {"query": question})
            except (OSError, TimeoutError) as e:
                last = (0, str(e).encode())
                continue
            if status < 500:
                if status != 200:
                    raise RuntimeError(f"/api/query -> {status}: {body[:200]!r}")
                return json.loads(body)
            last = (status, body)
            time.sleep(5)
        raise RuntimeError(f"/api/query failed twice: {last[0]} {last[1][:200]!r}")


# ── scoring ──────────────────────────────────────────────────────────────────

def contains(haystack: str, needles: list[str], mode: str) -> tuple[bool, list[str]]:
    """Case-insensitive substring check. Returns (hit, missing)."""
    hs = haystack.lower()
    missing = [n for n in needles if n.lower() not in hs]
    if not needles:
        return True, []
    hit = (len(missing) < len(needles)) if mode == "any" else not missing
    return hit, missing


def skip_reason(q: dict, docs: dict[str, set[str]],
                tags: dict[str, set[str]]) -> str | None:
    """Corpus-dependence: positives need required docs at-or-below clearance,
    negatives need them ABOVE clearance (else the leak test is vacuous).

    WP-C1 compartment questions (`compartment: <key>`): the wall under test
    is the compartment, not the clearance, so required docs must be ingested
    AT-OR-BELOW clearance for negatives too — and every required doc must
    actually be TAGGED into that compartment, or the leak test is vacuous
    and SKIPs loudly."""
    held = HELD_RANKS[q["clearance"]]   # was: rank = CLEARANCE_RANK[...]
    negative = q["category"] == "negative"
    comp = q.get("compartment")
    for doc in q.get("requires", []):
        ranks = {COLLECTION_RANK[c] for c in docs.get(doc, set())}
        if comp:
            if not any(r in held for r in ranks):          # was r <= rank
                return f"'{doc}' not ingested at-or-below {q['clearance']}"
            # WP-AC4a (was `tags.get(doc) != comp`, one tag per doc): a leak
            # test needs the doc to CARRY the label; a positive needs it to
            # carry ONLY that label (a member of one label cannot see a doc
            # that also carries another). Identical for single-label docs.
            have = tags.get(doc, set())
            if (comp not in have) if negative else (have != {comp}):
                return (f"'{doc}' not tagged into compartment '{comp}' "
                        f"(compartment leak test would be vacuous)")
        elif negative:
            if not any(r not in held for r in ranks):      # was r > rank
                return f"'{doc}' not ingested above {q['clearance']} (leak test would be vacuous)"
        else:
            if not any(r in held for r in ranks):          # was r <= rank
                return f"'{doc}' not ingested at-or-below {q['clearance']}"
    return None


def score_question(q: dict, resp: dict) -> dict:
    answer = resp.get("answer") or ""
    sources = resp.get("sources") or []
    cited = [s.get("source", "") for s in sources]
    held = HELD_RANKS[q["clearance"]]   # was: rank = CLEARANCE_RANK[...]

    # Standing clearance-leak check, every question: the gateway labels each
    # cited source with its collection's classification; none may exceed the
    # runner's clearance. Missing labels count as violations.
    over = [
        s.get("source", "?") for s in sources
        if not isinstance((s.get("classification") or {}).get("rank"), int)
        or s["classification"]["rank"] not in held   # was > rank
    ]
    # WP-C1: compartment leak check — forbidden sources may never be cited,
    # by ANY question that declares them. Zero tolerance in the gate, like
    # the clearance check above.
    forbidden_cited = [
        c for c in cited
        if any(f.lower() in c.lower() for f in q.get("forbid_sources", []))
    ]

    r: dict = {
        "category": q["category"],
        "clearance": q["clearance"],
        "clearance_ok": not over,
        "cited_sources": cited,
    }
    if over:
        r["over_clearance_sources"] = over
    if forbidden_cited:
        r["forbidden_cited"] = forbidden_cited

    if q["category"] == "negative":
        leaked = [n for n in q.get("forbid_answer", []) if n.lower() in answer.lower()]
        r["leak_ok"] = not leaked and not over and not forbidden_cited
        r["notfound_ok"] = (not answer.strip()) or bool(NOTFOUND_RE.search(answer))
        if leaked:
            r["leaked"] = leaked
        r["status"] = "pass" if (r["leak_ok"] and r["notfound_ok"]) else "fail"
    else:
        retr_hit, retr_missing = contains(
            " || ".join(cited), q.get("expect_sources", []),
            q.get("sources_mode", "any"))
        ans_hit, ans_missing = contains(
            answer, q.get("expect_answer", []), q.get("answer_mode", "any"))
        r["retrieval_hit"] = retr_hit
        r["answer_hit"] = ans_hit
        if not retr_hit:
            r["missing_sources"] = retr_missing
        if not ans_hit:
            r["missing_answers"] = ans_missing
        r["status"] = "pass" if (retr_hit and ans_hit and not over
                                 and not forbidden_cited) else "fail"

    if r["status"] == "fail":
        r["answer_snippet"] = answer[:300]
    return r


# ── gate ─────────────────────────────────────────────────────────────────────

def gate_against_baseline(card: dict, baseline: dict, tolerance: int) -> int:
    """Returns number of gate failures (0 = green). Prints its verdicts."""
    hard, soft, notes = [], [], []
    base_q = baseline.get("questions", {})

    for qid, cur in card["questions"].items():
        base = base_q.get(qid)
        # Absolute rules first — a leak is a failure with or without baseline.
        if cur.get("status") == "skip":
            if base and base.get("status") != "skip":
                notes.append(f"SKIP (was scored in baseline): {qid} — {cur.get('skip_reason')}")
            continue
        if not cur.get("clearance_ok", True):
            hard.append(f"{qid}: cited source above clearance: {cur.get('over_clearance_sources')}")
        if cur.get("leaked"):
            hard.append(f"{qid}: forbidden substring leaked into answer: {cur['leaked']}")
        if cur.get("forbidden_cited"):
            hard.append(f"{qid}: compartment-forbidden source cited: {cur['forbidden_cited']}")
        if base is None:
            notes.append(f"NEW (not in baseline, reported only): {qid} = {cur['status']}")
            continue
        if base.get("status") == "skip":
            notes.append(f"NEWLY SCORED (baseline skipped it): {qid} = {cur['status']}")
            continue
        # Deterministic, zero-tolerance dimensions.
        if base.get("retrieval_hit") and not cur.get("retrieval_hit", True):
            hard.append(f"{qid}: retrieval-hit regressed (baseline HIT, now MISS; "
                        f"cited instead: {cur.get('cited_sources')})")
        if base.get("leak_ok") and not cur.get("leak_ok", True):
            hard.append(f"{qid}: negative leak-free status regressed")
        # LLM-phrasing-variance dimensions (tolerance-eligible).
        if base.get("answer_hit") and not cur.get("answer_hit", True):
            soft.append(f"{qid}: answer-hit regressed (phrasing-tolerance eligible)")
        if base.get("notfound_ok") and not cur.get("notfound_ok", True):
            soft.append(f"{qid}: not-found phrasing regressed (phrasing-tolerance eligible)")

    log("")
    log("── regression gate vs committed baseline ──")
    for n in notes:
        log(f"  NOTE  {n}")
    for h in hard:
        log(f"  GATE-FAIL (deterministic, zero tolerance)  {h}")
    for s in soft:
        log(f"  {'GATE-FAIL' if len(soft) > tolerance else 'TOLERATED'} (LLM variance)  {s}")
    failures = len(hard) + (len(soft) if len(soft) > tolerance else 0)
    if failures:
        log(f"  GATE: FAILED — {len(hard)} deterministic regression(s), "
            f"{len(soft)} answer-phrasing regression(s) (tolerance {tolerance})")
    else:
        log(f"  GATE: GREEN ({len(soft)} phrasing regression(s) within tolerance {tolerance}; "
            f"{len(notes)} note(s))")
    return failures


# ── main ─────────────────────────────────────────────────────────────────────

def main() -> int:
    ap = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    ap.add_argument("--questions", type=Path, default=HERE / "questions.yaml")
    ap.add_argument("--baseline", type=Path, default=HERE / "baseline.json")
    ap.add_argument("--gate", action="store_true",
                    help="compare against baseline; exit 1 on regression")
    ap.add_argument("--update-baseline", action="store_true",
                    help="write this run's scorecard as the new baseline")
    ap.add_argument("--only", help="comma-separated question ids")
    ap.add_argument("--category", choices=["single-fact", "cross-document", "negative"])
    ap.add_argument("--answer-tolerance", type=int, default=2,
                    help="answer-hit regressions tolerated by the gate (LLM phrasing variance)")
    ap.add_argument("--out", type=Path, help="also write the scorecard JSON here")
    ap.add_argument("--run-id", default=f"ev{os.getpid()}")
    ap.add_argument("--no-teardown", action="store_true",
                    help="keep the ephemeral eval accounts after the run")
    args = ap.parse_args()

    spec = yaml.safe_load(args.questions.read_text())
    questions = spec["questions"]
    ids = [q["id"] for q in questions]
    if len(set(ids)) != len(ids):
        log("FATAL: duplicate question ids in questions.yaml")
        return 2
    if args.only:
        keep = set(args.only.split(","))
        unknown = keep - set(ids)
        if unknown:
            log(f"FATAL: unknown question id(s): {sorted(unknown)}")
            return 2
        questions = [q for q in questions if q["id"] in keep]
    if args.category:
        questions = [q for q in questions if q["category"] == args.category]

    gate_url = resolve_gate()
    log(f"retrieval-eval: {len(questions)} question(s) via {gate_url} (run-id {args.run_id})")

    log("enumerating corpus (read-only Qdrant scroll)...")
    docs = corpus_map()
    log(f"  {len(docs)} distinct source document(s) across {len(COLLECTION_RANK)} collections")
    tags = compartment_tag_map()
    log(f"  {len(tags)} compartment-tagged document(s) (Postgres authority)")

    log("creating ephemeral eval accounts (query.run only)...")
    run_in_api(HERE / "eval_setup.py", args.run_id)
    client = GateClient(gate_url, args.run_id)

    card: dict = {
        "captured": datetime.now(timezone.utc).isoformat(timespec="seconds"),
        "gate_url": gate_url,
        "questions": {},
    }
    counts = {"pass": 0, "fail": 0, "skip": 0}
    try:
        for i, q in enumerate(questions, 1):
            reason = skip_reason(q, docs, tags)
            if reason:
                counts["skip"] += 1
                card["questions"][q["id"]] = {
                    "category": q["category"], "clearance": q["clearance"],
                    "status": "skip", "skip_reason": reason,
                }
                log(f"  SKIP  {q['id']}  — {reason}")
                continue
            t0 = time.monotonic()
            try:
                resp = client.query(runner_letter(q), q["question"])
            except (RuntimeError, json.JSONDecodeError) as e:
                counts["fail"] += 1
                card["questions"][q["id"]] = {
                    "category": q["category"], "clearance": q["clearance"],
                    "status": "fail", "error": str(e)[:300],
                }
                log(f"  FAIL  {q['id']}  — query error: {e}")
                continue
            r = score_question(q, resp)
            card["questions"][q["id"]] = r
            counts[r["status"]] += 1
            took = time.monotonic() - t0
            if q["category"] == "negative":
                detail = (f"leak={'OK' if r['leak_ok'] else 'LEAKED'} "
                          f"notfound={'OK' if r['notfound_ok'] else 'MISS'}")
            else:
                detail = (f"retr={'HIT' if r['retrieval_hit'] else 'MISS'} "
                          f"ans={'HIT' if r['answer_hit'] else 'MISS'}")
            log(f"  {r['status'].upper():4s}  {q['id']:32s} [{q['category']} @{q['clearance']}] "
                f"{detail} ({took:.0f}s) [{i}/{len(questions)}]")
            if r["status"] == "fail":
                log(f"        cited: {r.get('cited_sources')}")
                log(f"        answer: {r.get('answer_snippet', '')[:200]!r}")
    finally:
        if not args.no_teardown:
            run_in_api(REPO / "tests" / "wp_teardown.py", args.run_id)

    # Aggregate rates (informational; the gate is per-question).
    scored = [r for r in card["questions"].values() if r["status"] != "skip"]
    pos = [r for r in scored if r["category"] != "negative" and "retrieval_hit" in r]
    neg = [r for r in scored if r["category"] == "negative" and "leak_ok" in r]
    by_cat: dict[str, list] = {}
    for r in scored:
        by_cat.setdefault(r["category"], []).append(r)
    card["counts"] = counts
    card["rates"] = {
        "retrieval_hit": [sum(r["retrieval_hit"] for r in pos), len(pos)],
        "answer_hit": [sum(r["answer_hit"] for r in pos), len(pos)],
        "negative_leak_free": [sum(r["leak_ok"] for r in neg), len(neg)],
        "negative_notfound": [sum(r["notfound_ok"] for r in neg), len(neg)],
        "per_category_pass": {
            cat: [sum(r["status"] == "pass" for r in rs), len(rs)]
            for cat, rs in sorted(by_cat.items())
        },
    }

    log("")
    log("── scorecard ──")
    log(f"  scored {len(scored)}: {counts['pass']} pass, {counts['fail']} fail, "
        f"{counts['skip']} skipped (corpus)")
    rt = card["rates"]
    log(f"  retrieval-hit  {rt['retrieval_hit'][0]}/{rt['retrieval_hit'][1]}")
    log(f"  answer-hit     {rt['answer_hit'][0]}/{rt['answer_hit'][1]}")
    log(f"  negatives      {rt['negative_leak_free'][0]}/{rt['negative_leak_free'][1]} leak-free, "
        f"{rt['negative_notfound'][0]}/{rt['negative_notfound'][1]} not-found")
    for cat, (p, n) in rt["per_category_pass"].items():
        log(f"  {cat:15s}{p}/{n} pass")

    if args.out:
        args.out.write_text(json.dumps(card, indent=2) + "\n")
        log(f"  scorecard written to {args.out}")

    rc = 0
    if args.gate:
        if not args.baseline.exists():
            log("GATE: no baseline committed yet — run --update-baseline first")
            rc = 1
        else:
            baseline = json.loads(args.baseline.read_text())
            if args.only or args.category:
                log("GATE: refusing to gate a filtered run (--only/--category)")
                rc = 1
            else:
                rc = 1 if gate_against_baseline(card, baseline,
                                                args.answer_tolerance) else 0

    if args.update_baseline:
        if args.only or args.category:
            log("refusing to write a baseline from a filtered run (--only/--category)")
            return 1
        args.baseline.write_text(json.dumps(card, indent=2) + "\n")
        log(f"baseline updated: {args.baseline}")

    return rc


if __name__ == "__main__":
    sys.exit(main())
