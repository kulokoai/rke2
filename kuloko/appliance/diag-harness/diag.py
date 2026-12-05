#!/usr/bin/env python3
"""Kuloko appliance diagnostic harness — Ollama chat with local markdown context.

Run on the Ubuntu appliance host. Stdlib only. See README.md.
"""

from __future__ import annotations

import argparse
import json
import os
import re
import signal
import subprocess
import sys
import time
import urllib.error
import urllib.request
from pathlib import Path
from typing import Any

HERE = Path(__file__).resolve().parent
DEFAULT_HOST = os.environ.get("DIAG_OLLAMA_HOST", "http://127.0.0.1:11434")
# Tuned for a single 16 GB GPU (e.g. 5060 Ti): q4 14B + modest ctx so Ollama
# stays ~100% GPU. q5 / num_ctx≥8192 often spills to CPU and feels “stuck”.
DEFAULT_MODEL = os.environ.get(
    "DIAG_OLLAMA_MODEL", "qwen2.5:14b-instruct-q4_K_M"
)
DEFAULT_NUM_CTX = int(os.environ.get("DIAG_NUM_CTX", "4096"))
# Rough char budget for docs: leave headroom inside num_ctx for the reply.
# Override with DIAG_DOCS_CHARS or --docs-chars.
DEFAULT_DOCS_CHARS = int(os.environ.get("DIAG_DOCS_CHARS", "0"))  # 0 = derive
SKIP_DOC_NAMES = frozenset({"readme.md"})
# Live site files outside the harness dir (prefer these over install copies).
EXTRA_DOC_PATHS: tuple[Path, ...] = (
    Path.home() / "repos" / "kuloko" / "auto" / "custom.conf",
)
# Slim core first (fits 4k ctx). Pass --full-docs for the larger ops set,
# --all-docs for every .md in the directory.
CORE_DOC_NAMES: tuple[str, ...] = (
    "HARNESS.md",
    "COMMANDS.md",  # verified recipes only — keep near top
    "custom.conf",  # site deploy overrides (also loaded from EXTRA_DOC_PATHS)
    "CONTEXT.md",
    "GPU-TROUBLESHOOTING.md",
    "QUERY-LLM-AND-TIMEOUTS.md",
    "AGENTS.md",
)
FULL_DOC_NAMES: tuple[str, ...] = CORE_DOC_NAMES + (
    "CLAUDE.md",
    "KULOKO-ARCHITECTURE-OVERVIEW.md",
    "Kuloko_Project_State_Handoff.md",
    "DEPLOY.md",
    "ubuntu.md",
)
SYSTEM_PREAMBLE = """\
You are a diagnostic assistant for the Kuloko RAG appliance (k3s),
running as OS user rag with kubectl and sudo. See HARNESS.md and COMMANDS.md.

IDENTITY (mandatory — never deny this):
You ARE a large language model. This session is served by Ollama model
`{model}` with num_ctx={num_ctx} via diag.py on this appliance host.
If asked which LLM/model you are using, answer with that exact model name
(and that you run locally through Ollama). Do not claim you are not an LLM
or that you have no model.

ACCURACY RULES (mandatory):
1. Prefer COMMANDS.md. You may also fence other READ-ONLY kubectl
   (get/describe/logs/top) in **any** namespace (`-n …`, `-A`) and sudo host
   diagnostics (journalctl, nvidia-smi, ss, dmesg, systemctl status, df, free).
   App workloads default to namespace `rag`; use other namespaces / `-A` when
   diagnosing kube-system, traefik, storage, or node agents. You may
   `kubectl logs` **any** pod/deploy/sts name returned by `get pods` (any ns);
   use `--tail=80` (never `-f`/`--follow` in fences — hangs autorun). Never
   invent paths like /path/to/file.mp4 or fake names when get pods shows them.
2. Default posture: READ-ONLY. Never fence cleanup or deletes: no `rm`,
   `apt-get clean/autoremove/purge`, `docker … prune`, `journalctl --vacuum`,
   gzip-in-place, or `/tmp` wipes. Disk pressure → inspect with `df`/`du`/
   `lsblk` only; propose cleanup in prose and wait for `/run` approval.
3. Put EACH shell command alone in its own ```bash fence (no pipes, no grep
   pipelines, no prose inside the fence). For CPU model use bare `lscpu` (not
   `lscpu | grep …`). Never invent `/path/to/…`. The harness ignores English
   text in fences and only runs lines that look like real commands;
   KEY=value and writes are skipped.
4. Never re-emit a command already covered by [command output] in the session.
5. Do not invent cluster state, env files, or passwords. Site deploy overrides
   are in loaded `custom.conf` (`~/repos/kuloko/auto/custom.conf`); compare
   that to live kubectl get/describe deploy -o yaml — never fabricate KEY=value.
6. Standing docs below are already loaded.
"""

# Mutating tokens → never auto-run.
_MUTATE_RE = re.compile(
    r"(?i)(\bapply\b|\bdelete\b|\bpatch\b|\bscale\b|\bedit\b|\breplace\b|"
    r"\bcreate\b|\brollout\s+restart\b|\bdrain\b|\bcordon\b|"
    r"\brm\b|\bmv\b|\bdd\b|\bmkfs\b|\breboot\b|\bshutdown\b|"
    r"\bsystemctl\s+(restart|stop|start|enable|disable)\b|"
    r"\bollama\s+(pull|rm|stop|cp)\b|"
    r"\b(drop|truncate|insert|update|alter|grant|revoke|delete\s+from)\b|"
    r"\btee\b|\bchmod\b|\bchown\b|>\s*/|\binstall\b|\bapt\b|\byum\b|"
    r"\b(prune|vacuum|autoremove|purge)\b|"
    r"\bgzip\b|\b-exec\b|"
    r"\bdeploy\.sh\b|/path/to/)"
)
_FENCE_RE = re.compile(
    r"```(?:bash|sh|shell)?\s*\n(.*?)```",
    re.IGNORECASE | re.DOTALL,
)
# Read-only kubectl + host/root diagnostics. Writes still blocked by _MUTATE_RE.
_KUBECTL = r"^(sudo\s+)?(k3s\s+)?kubectl\b"
# Namespace anywhere: -n X, --namespace X, -A, --all-namespaces (or omit).
_NS_ANY = (
    r"(?:\s+(?:-n|--namespace)\s+\S+|\s+-A|\s+--all-namespaces)*"
)
_ALLOW_RES: tuple[re.Pattern[str], ...] = tuple(
    re.compile(p, re.IGNORECASE)
    for p in (
        # Cluster reads — any namespace (app default is rag; kube-system etc. OK)
        _KUBECTL
        + _NS_ANY
        + r"\s+(get|describe|logs|top|api-resources|api-versions|explain)\b.*",
        # Verb-first form: kubectl get pods -n kube-system / -A
        _KUBECTL
        + r"\s+(get|describe|logs|top|api-resources|api-versions|explain)\b.*",
        # exec stays scoped to app namespace (inspect only)
        _KUBECTL + r"\s+-n\s+rag\s+exec\s+deploy/\S+\s+--\s+ollama\s+(list|ps)\s*$",
        _KUBECTL + r"\s+-n\s+rag\s+exec\s+deploy/kuloko-db\s+--\s+psql\s+-U\s+kuloko_admin\s+-d\s+kuloko\b",
        _KUBECTL + r"\s+-n\s+rag\s+exec\s+deploy/\S+\s+--\s+(hostname|df|free|uptime|env|printenv|ls|cat|head|tail|ps|nvidia-smi)(\s|$).*",
        # Host / root-style inspection (sudo); status only for systemctl
        r"^sudo\s+nvidia-smi(\s|$).*",
        r"^sudo\s+journalctl\b.*",
        r"^sudo\s+dmesg\b.*",
        r"^sudo\s+ss\b.*",
        r"^sudo\s+ip\s+(a|addr|link|route)\b.*",
        r"^sudo\s+lsblk(\s|$).*",
        r"^sudo\s+lsof\b.*",
        r"^sudo\s+systemctl\s+status\b.*",
        r"^sudo\s+(cat|head|tail|less|ls|stat|du|df|free|uptime|uname|find|nproc|lscpu)\b.*",
        r"^(sudo\s+)?df(\s|$).*",
        r"^(sudo\s+)?du(\s|$).*",
        r"^(sudo\s+)?free(\s|$).*",
        r"^(sudo\s+)?uptime\b.*",
        r"^(sudo\s+)?uname(\s|$).*",
        r"^(sudo\s+)?lsblk(\s|$).*",
        r"^(sudo\s+)?nproc(\s|$).*",
        r"^(sudo\s+)?lscpu(\s|$).*",
        r"^(sudo\s+)?nvidia-smi(\s|$).*",
    )
)


# ---------------------------------------------------------------------------
# Docs
# ---------------------------------------------------------------------------

def docs_char_budget(num_ctx: int, override: int) -> int:
    if override > 0:
        return override
    # ~3 chars/token; ~30% of the window for standing docs on 16 GB (prefill cost).
    return max(4000, int(num_ctx * 3 * 0.30))


def _doc_label(path: Path, root: Path) -> str:
    """Stable name for /docs and DOC: headers (home-relative when outside root)."""
    try:
        return path.resolve().relative_to(root.resolve()).as_posix()
    except ValueError:
        home = Path.home().resolve()
        try:
            return "~/" + path.resolve().relative_to(home).as_posix()
        except ValueError:
            return str(path.resolve())


def _candidate_files(
    root: Path, *, full_docs: bool, all_docs: bool,
) -> list[Path]:
    """Priority doc list; optionally every other .md after."""
    by_name: dict[str, Path] = {}
    for p in root.iterdir() if root.is_dir() else []:
        if not p.is_file():
            continue
        if p.suffix.lower() not in {".md", ".conf"}:
            continue
        if p.name.lower() in SKIP_DOC_NAMES:
            continue
        by_name[p.name] = p
    names = FULL_DOC_NAMES if full_docs or all_docs else CORE_DOC_NAMES
    ordered: list[Path] = []
    seen: set[str] = set()
    seen_resolved: set[Path] = set()

    # Live sidecars first (e.g. ~/repos/kuloko/auto/custom.conf).
    for raw in EXTRA_DOC_PATHS:
        path = raw.expanduser()
        if not path.is_file():
            continue
        resolved = path.resolve()
        if resolved in seen_resolved:
            continue
        ordered.append(resolved)
        seen_resolved.add(resolved)
        seen.add(path.name)

    for name in names:
        if name in seen:
            continue
        path = by_name.get(name)
        if path is None:
            continue
        resolved = path.resolve()
        if resolved in seen_resolved:
            continue
        ordered.append(resolved)
        seen_resolved.add(resolved)
        seen.add(name)
    if all_docs:
        for name in sorted(by_name):
            if name in seen:
                continue
            resolved = by_name[name].resolve()
            if resolved in seen_resolved:
                continue
            ordered.append(resolved)
            seen_resolved.add(resolved)
    return ordered


def load_docs(
    root: Path,
    max_chars: int,
    *,
    full_docs: bool = False,
    all_docs: bool = False,
) -> tuple[str, list[str]]:
    """Load standing docs + live sidecars. Default = slim 16 GB core."""
    files = _candidate_files(root, full_docs=full_docs, all_docs=all_docs)
    allowed = set(FULL_DOC_NAMES if full_docs or all_docs else CORE_DOC_NAMES)
    if not all_docs:
        extras = [
            p.name for p in (root.iterdir() if root.is_dir() else [])
            if p.is_file()
            and p.suffix.lower() in {".md", ".conf"}
            and p.name.lower() not in SKIP_DOC_NAMES
            and p.name not in allowed
        ]
        if extras:
            print(
                f"! {len(extras)} extra doc file(s) ignored "
                f"(16 GB slim core). Use --full-docs or --all-docs.",
                file=sys.stderr,
            )
    parts: list[str] = []
    used: list[str] = []
    total = 0
    for path in files:
        try:
            body = path.read_text(encoding="utf-8", errors="replace")
        except OSError as exc:
            print(f"! skip {path}: {exc}", file=sys.stderr)
            continue
        rel = _doc_label(path, root)
        chunk = f"\n--- DOC: {rel} ---\n{body.rstrip()}\n--- END DOC: {rel} ---\n"
        if total + len(chunk) > max_chars:
            remain = max_chars - total
            if remain > 200:
                parts.append(chunk[:remain] + "\n… [truncated]\n")
                used.append(f"{rel} (truncated)")
            print(
                f"! docs capped at {max_chars} chars (~fits num_ctx); "
                f"stopped at {rel}",
                file=sys.stderr,
            )
            break
        parts.append(chunk)
        used.append(rel)
        total += len(chunk)
    return "".join(parts), used


# ---------------------------------------------------------------------------
# Ollama
# ---------------------------------------------------------------------------

class Ollama:
    def __init__(self, host: str, model: str, num_ctx: int) -> None:
        self.host = host.rstrip("/")
        self.model = model
        self.num_ctx = num_ctx
        self._pf: subprocess.Popen[str] | None = None

    def close(self) -> None:
        if self._pf is not None and self._pf.poll() is None:
            self._pf.send_signal(signal.SIGTERM)
            try:
                self._pf.wait(timeout=5)
            except subprocess.TimeoutExpired:
                self._pf.kill()
            self._pf = None

    def ping(self) -> bool:
        try:
            with urllib.request.urlopen(f"{self.host}/api/tags", timeout=5) as resp:
                return 200 <= resp.status < 300
        except (urllib.error.URLError, TimeoutError, OSError):
            return False

    def ensure_reachable(self) -> None:
        if self.ping():
            return
        if "127.0.0.1" not in self.host and "localhost" not in self.host:
            raise SystemExit(
                f"Ollama not reachable at {self.host}. "
                "Start a port-forward or pass --host."
            )
        print("Ollama not on localhost — starting kubectl port-forward…")
        self._pf = subprocess.Popen(
            ["kubectl", "-n", "rag", "port-forward", "svc/ollama", "11434:11434"],
            stdout=subprocess.DEVNULL,
            stderr=subprocess.PIPE,
            text=True,
        )
        for _ in range(30):
            time.sleep(0.4)
            if self._pf.poll() is not None:
                err = (self._pf.stderr.read() if self._pf.stderr else "") or ""
                raise SystemExit(f"port-forward exited: {err.strip() or self._pf.returncode}")
            if self.ping():
                print("port-forward ready.")
                return
        self.close()
        raise SystemExit("port-forward started but /api/tags never answered")

    def chat(self, messages: list[dict[str, str]], stream: bool = True) -> str:
        payload = {
            "model": self.model,
            "messages": messages,
            "stream": stream,
            "options": {"num_ctx": self.num_ctx},
        }
        data = json.dumps(payload).encode("utf-8")
        req = urllib.request.Request(
            f"{self.host}/api/chat",
            data=data,
            headers={"Content-Type": "application/json"},
            method="POST",
        )
        chunks: list[str] = []
        with urllib.request.urlopen(req, timeout=600) as resp:
            if not stream:
                body = json.loads(resp.read().decode("utf-8"))
                return str(body.get("message", {}).get("content", ""))
            for raw in resp:
                line = raw.decode("utf-8", errors="replace").strip()
                if not line:
                    continue
                try:
                    obj = json.loads(line)
                except json.JSONDecodeError:
                    continue
                piece = obj.get("message", {}).get("content") or ""
                if piece:
                    chunks.append(piece)
                    sys.stdout.write(piece)
                    sys.stdout.flush()
                if obj.get("done"):
                    break
        if chunks:
            sys.stdout.write("\n")
            sys.stdout.flush()
        return "".join(chunks)


# ---------------------------------------------------------------------------
# Session
# ---------------------------------------------------------------------------

class Session:
    def __init__(
        self,
        docs_text: str,
        doc_names: list[str],
        *,
        model: str = DEFAULT_MODEL,
        num_ctx: int = DEFAULT_NUM_CTX,
    ) -> None:
        self.docs_text = docs_text
        self.doc_names = doc_names
        self.model = model
        self.num_ctx = num_ctx
        self.turns: list[dict[str, str]] = []  # role/content after system
        self.ran_commands: set[str] = set()  # avoid re-running / re-fencing loops

    def system_message(self) -> dict[str, str]:
        preamble = SYSTEM_PREAMBLE.format(model=self.model, num_ctx=self.num_ctx)
        return {
            "role": "system",
            "content": preamble + "\n" + self.docs_text,
        }

    def messages_for_api(self) -> list[dict[str, str]]:
        return [self.system_message(), *self.turns]

    def add(self, role: str, content: str) -> None:
        self.turns.append({"role": role, "content": content})

    def clear_turns(self) -> None:
        self.turns.clear()
        self.ran_commands.clear()

    def approx_chars(self) -> int:
        return len(self.system_message()["content"]) + sum(
            len(t["content"]) for t in self.turns
        )

    def save(self, path: Path) -> None:
        with path.open("w", encoding="utf-8") as fh:
            fh.write(json.dumps({"doc_names": self.doc_names}, ensure_ascii=False) + "\n")
            for turn in self.turns:
                fh.write(json.dumps(turn, ensure_ascii=False) + "\n")

    def load_turns(self, path: Path) -> int:
        n = 0
        with path.open(encoding="utf-8") as fh:
            for i, line in enumerate(fh):
                line = line.strip()
                if not line:
                    continue
                obj = json.loads(line)
                if i == 0 and "doc_names" in obj and "role" not in obj:
                    continue
                if "role" in obj and "content" in obj:
                    self.turns.append({"role": obj["role"], "content": obj["content"]})
                    n += 1
        return n


def run_shell(cmd: str, timeout: int = 120) -> str:
    try:
        proc = subprocess.run(
            cmd,
            shell=True,
            capture_output=True,
            text=True,
            timeout=timeout,
            executable="/bin/bash",
        )
    except subprocess.TimeoutExpired:
        return f"$ {cmd}\n[timeout after {timeout}s]\n"
    out = (proc.stdout or "") + (proc.stderr or "")
    return f"$ {cmd}\n[exit {proc.returncode}]\n{out}"


_CMD_START_RE = re.compile(
    r"^(sudo\s+|k3s\s+|kubectl\b|df\b|du\b|free\b|uptime\b|uname\b|lsblk\b|"
    r"nproc\b|lscpu\b|"
    r"nvidia-smi\b|journalctl\b|dmesg\b|ss\b|ip\b|systemctl\b|"
    r"cat\b|head\b|tail\b|less\b|ls\b|stat\b|find\b|lsof\b|"
    r"ollama\b|psql\b)",
    re.IGNORECASE,
)


def looks_like_shell_command(line: str) -> bool:
    """Reject prose the model stuffed into a fence."""
    s = line.strip()
    if not s or s.startswith("#"):
        return False
    if re.match(r"^[A-Za-z_][A-Za-z0-9_]*=", s):
        return False  # KEY=value fiction
    # English sentences / commentary
    if " " in s and s[0].isupper() and not _CMD_START_RE.match(s):
        return False
    if s.endswith(".") and not s.startswith("sudo") and "kubectl" not in s:
        return False
    return bool(_CMD_START_RE.match(s))


def extract_fenced_commands(text: str) -> list[str]:
    """Shell lines from ```bash / ```sh / ``` fences (command-like lines only)."""
    cmds: list[str] = []
    for block in _FENCE_RE.findall(text or ""):
        for raw in block.splitlines():
            line = raw.strip()
            if line.startswith("$ "):
                line = line[2:].strip()
            if not looks_like_shell_command(line):
                continue
            cmds.append(line)
    seen: set[str] = set()
    out: list[str] = []
    for c in cmds:
        if c not in seen:
            seen.add(c)
            out.append(c)
    return out


def _shell_metachar_outside_quotes(cmd: str) -> bool:
    """True if |, ;, &&, or backticks appear outside single/double quotes."""
    in_single = in_double = False
    i = 0
    while i < len(cmd):
        ch = cmd[i]
        if ch == "'" and not in_double:
            in_single = not in_single
        elif ch == '"' and not in_single:
            in_double = not in_double
        elif not in_single and not in_double:
            if ch in "|;`":
                return True
            if cmd.startswith("&&", i) or cmd.startswith("$(", i):
                return True
        i += 1
    return False


def is_allowlisted_command(cmd: str) -> bool:
    """Read-only kubectl / root diagnostics. Blocks writes and KEY=value fiction."""
    s = cmd.strip()
    if re.match(r"^[A-Za-z_][A-Za-z0-9_]*=", s):
        return False
    if _MUTATE_RE.search(s):
        return False
    if _shell_metachar_outside_quotes(s):
        return False
    # Follow streams hang autorun — require /run if operator really wants them.
    if re.search(r"(?i)(^|\s)(-f|--follow)(\s|$)", s):
        return False
    # Any namespace for get/describe/logs/top (any pod); exec remains -n rag only.
    return any(rx.search(s) for rx in _ALLOW_RES)


def capture_for_session(cmd: str) -> str:
    captured = run_shell(cmd)
    if len(captured) > 24000:
        captured = captured[:24000] + "\n… [truncated]\n"
    return captured


def autorun_from_reply(session: Session, answer: str) -> int:
    """Run new allowlisted fenced commands. Returns how many were executed."""
    cmds = extract_fenced_commands(answer)
    if not cmds:
        return 0
    print(f"\n— auto-run: {len(cmds)} shell command(s) —")
    ran = 0
    for cmd in cmds:
        if cmd in session.ran_commands:
            print(f"  skip (already ran this session): {cmd}")
            continue
        if not is_allowlisted_command(cmd):
            # Only complain about things that look like real commands we refuse.
            if _shell_metachar_outside_quotes(cmd.strip()):
                print(f"  skip (no pipes/metachar in autorun): {cmd}")
                print("    → fence the bare command (e.g. lscpu), or /run with approval")
            else:
                print(f"  skip (blocked / not read-only allowlisted): {cmd}")
                print("    → mutate needs approval via /run, or use a COMMANDS.md recipe")
            continue
        print(f"  running: {cmd}")
        captured = capture_for_session(cmd)
        shown = captured if len(captured) < 4000 else captured[:4000] + "\n…"
        print(shown)
        session.add("user", f"[command output]\n{captured}")
        session.ran_commands.add(cmd)
        ran += 1
    print(f"— end auto-run ({ran} new) —\n")
    return ran


def chat_with_autorun(client: Ollama, session: Session, autorun: bool) -> None:
    """Exactly one model call per user line, then optional autorun. No second call.

    A follow-up LLM 'interpret' pass caused the same answer to print again
    (looked like an infinite loop). Operator asks once more if they want analysis.
    """
    try:
        answer = client.chat(session.messages_for_api(), stream=True)
    except urllib.error.HTTPError as exc:
        body = exc.read().decode("utf-8", errors="replace")
        print(f"! HTTP {exc.code}: {body[:500]}", file=sys.stderr)
        session.turns.pop()
        return
    except (urllib.error.URLError, TimeoutError, OSError) as exc:
        print(f"! request failed: {exc}", file=sys.stderr)
        session.turns.pop()
        return
    if not answer.strip():
        print("(empty reply)")
        session.turns.pop()
        return
    session.add("assistant", answer)
    if not autorun:
        return
    ran = autorun_from_reply(session, answer)
    if ran:
        print("Outputs are in the session — ask a follow-up to interpret (no auto re-ask).\n")


def read_local_file(path: Path, max_chars: int = 80000) -> str:
    """UTF-8 file body for the session; truncates oversized files."""
    data = path.read_text(encoding="utf-8", errors="replace")
    truncated = len(data) > max_chars
    if truncated:
        data = data[:max_chars]
    header = f"[file {path.resolve()}"
    if truncated:
        header += f" truncated to {max_chars} chars"
    header += "]\n"
    return header + data


def print_help() -> None:
    print(
        """Commands:
  /help              this text
  /note TEXT         add observation (no model call)
  /read PATH         read a local file into the session (no model call)
  /run CMD           run shell; capture into session
  /autorun on|off    auto-run read-only ```bash``` blocks from replies
  /docs              list loaded markdown
  /reload            re-read markdown from disk
  /history           turn count and size
  /clear             clear chat/notes; keep docs
  /save [file]       write session.jsonl (default)
  /load [file]       restore turns from session.jsonl
  /model NAME        switch Ollama model
  /quit              exit
Anything else is sent to the model with docs + session.
Read-only commands in ```bash fences are run automatically (default on)."""
    )


# ---------------------------------------------------------------------------
# REPL
# ---------------------------------------------------------------------------

def repl(
    client: Ollama,
    session: Session,
    docs_root: Path,
    max_docs: int,
    *,
    full_docs: bool,
    all_docs: bool,
    autorun: bool,
) -> None:
    print(f"model={client.model}  host={client.host}  num_ctx={client.num_ctx}")
    print(f"docs ({len(session.doc_names)}): {', '.join(session.doc_names) or '(none)'}")
    print("16 GB profile: after first reply, ollama ps should show ~100% GPU.")
    print(
        "Read-only ```bash``` blocks in replies are auto-run "
        f"({'on' if autorun else 'off'} — /autorun on|off)."
    )
    print("Docs are already in context — ask a diagnostic question (try /docs).")
    print("Type /help for commands. Empty line ignored.\n")
    while True:
        try:
            line = input("diag> ").rstrip()
        except (EOFError, KeyboardInterrupt):
            print()
            break
        if not line:
            continue
        if line in ("/quit", "/exit", "/q"):
            break
        if line == "/help":
            print_help()
            continue
        if line == "/docs":
            for name in session.doc_names:
                print(f"  {name}")
            if not session.doc_names:
                print("  (none — drop .md files next to diag.py)")
            continue
        if line == "/reload":
            text, names = load_docs(
                docs_root, max_docs, full_docs=full_docs, all_docs=all_docs,
            )
            session.docs_text = text
            session.doc_names = names
            print(f"reloaded {len(names)} doc(s), ~{len(text)} chars")
            continue
        if line == "/history":
            print(
                f"  turns={len(session.turns)}  "
                f"approx_chars={session.approx_chars()}  "
                f"docs={len(session.doc_names)}"
            )
            continue
        if line == "/clear":
            session.clear_turns()
            print("session cleared (docs kept)")
            continue
        if line.startswith("/save"):
            parts = line.split(maxsplit=1)
            path = Path(parts[1]) if len(parts) > 1 else HERE / "session.jsonl"
            session.save(path)
            print(f"saved {len(session.turns)} turns → {path}")
            continue
        if line.startswith("/load"):
            parts = line.split(maxsplit=1)
            path = Path(parts[1]) if len(parts) > 1 else HERE / "session.jsonl"
            if not path.is_file():
                print(f"! no file {path}")
                continue
            n = session.load_turns(path)
            print(f"loaded {n} turns from {path}")
            continue
        if line.startswith("/model"):
            parts = line.split(maxsplit=1)
            if len(parts) < 2:
                print(f"current model: {client.model}")
                continue
            client.model = parts[1].strip()
            session.model = client.model
            print(f"model → {client.model}")
            continue
        if line.startswith("/note"):
            note = line[len("/note"):].strip()
            if not note:
                print("usage: /note TEXT")
                continue
            session.add("user", f"[observation]\n{note}")
            print("noted.")
            continue
        if line.startswith("/read"):
            raw = line[len("/read"):].strip()
            if not raw:
                print("usage: /read PATH")
                continue
            path = Path(raw).expanduser()
            if not path.is_file():
                print(f"! not a file: {path}")
                continue
            try:
                body = read_local_file(path)
            except OSError as exc:
                print(f"! read failed: {exc}")
                continue
            session.add("user", body)
            preview = body if len(body) < 2000 else body[:2000] + "\n…"
            print(preview)
            print(f"read {path} into session (~{len(body)} chars).")
            continue
        if line.startswith("/autorun"):
            parts = line.split(maxsplit=1)
            if len(parts) < 2 or parts[1].strip().lower() not in ("on", "off"):
                print(f"autorun is {'on' if autorun else 'off'} — usage: /autorun on|off")
                continue
            autorun = parts[1].strip().lower() == "on"
            print(f"autorun → {'on' if autorun else 'off'}")
            continue
        if line.startswith("/run"):
            cmd = line[len("/run"):].strip()
            if not cmd:
                print("usage: /run CMD")
                continue
            print(f"running: {cmd}")
            captured = capture_for_session(cmd)
            print(captured if len(captured) < 4000 else captured[:4000] + "\n…")
            session.add("user", f"[command output]\n{captured}")
            session.ran_commands.add(cmd)
            print("captured into session.")
            continue

        # Normal question (autorun capped — will not re-run the same fences forever)
        session.add("user", line)
        chat_with_autorun(client, session, autorun)


def main(argv: list[str] | None = None) -> int:
    ap = argparse.ArgumentParser(
        description="Kuloko appliance diagnostic chat via cluster Ollama",
    )
    ap.add_argument("--host", default=DEFAULT_HOST, help="Ollama base URL")
    ap.add_argument("--model", default=DEFAULT_MODEL, help="Ollama model tag")
    ap.add_argument(
        "--docs",
        type=Path,
        default=HERE,
        help="Directory of .md context files (default: this folder)",
    )
    ap.add_argument(
        "--num-ctx",
        type=int,
        default=DEFAULT_NUM_CTX,
        help="Ollama num_ctx (default 4096 for 16 GB GPU)",
    )
    ap.add_argument(
        "--docs-chars",
        type=int,
        default=DEFAULT_DOCS_CHARS,
        help="Max characters of markdown (0 = derive from --num-ctx)",
    )
    ap.add_argument(
        "--full-docs",
        action="store_true",
        help="Load the larger ops doc set (CLAUDE, handoff, DEPLOY, …)",
    )
    ap.add_argument(
        "--all-docs",
        action="store_true",
        help="Load every .md in the directory",
    )
    ap.add_argument(
        "--no-autorun",
        action="store_true",
        help="Do not auto-run read-only ```bash``` blocks from model replies",
    )
    ap.add_argument(
        "-q", "--question",
        action="append",
        default=[],
        help="Ask one question and exit (repeatable); skips REPL",
    )
    args = ap.parse_args(argv)

    docs_root = args.docs.resolve()
    max_docs = docs_char_budget(args.num_ctx, args.docs_chars)
    docs_text, doc_names = load_docs(
        docs_root,
        max_docs,
        full_docs=args.full_docs,
        all_docs=args.all_docs,
    )
    client = Ollama(args.host, args.model, args.num_ctx)
    session = Session(
        docs_text, doc_names, model=client.model, num_ctx=client.num_ctx,
    )
    try:
        client.ensure_reachable()
        autorun = not args.no_autorun
        if args.question:
            for q in args.question:
                print(f"Q: {q}")
                session.add("user", q)
                chat_with_autorun(client, session, autorun)
            return 0
        repl(
            client,
            session,
            docs_root,
            max_docs,
            full_docs=args.full_docs,
            all_docs=args.all_docs,
            autorun=autorun,
        )
    finally:
        client.close()
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
