# Kuloko appliance diagnostic harness

CLI that talks to **Ollama in k3s** (default: the appliance **code** chat model)
with every `*.md`
in **its own directory** as standing context. Iterative troubleshooting: each
question, note, and command output stays in the session until you `/clear` or
quit.

**Runtime home on the appliance is `/home/rag/diag-harness` — not the git
checkout.** The copy under `appliance/diag-harness/` in the repo is only the
source; install copies it out.

## Install (on the appliance)

From a kuloko checkout (any path):

```bash
bash appliance/diag-harness/install.sh
```

That writes:

```
/home/rag/diag-harness/
  diag.py
  README.md
  HARNESS.md       # role: CLI diagnostics as user rag (kubectl + sudo)
  CONTEXT.md
  CLAUDE.md
  AGENTS.md
  KULOKO-ARCHITECTURE-OVERVIEW.md
  Kuloko_Project_State_Handoff.md
  DEPLOY.md
  GPU-TROUBLESHOOTING.md
  QUERY-LLM-AND-TIMEOUTS.md
  ubuntu.md
```

Docs are **copied** (not symlinked) so the harness does not depend on where the
repo lives. Re-run `install.sh` after pulling harness or doc updates.

Override destination: `DIAG_HARNESS_HOME=/somewhere bash install.sh`

## Run (16 GB GPU)

```bash
cd /home/rag/diag-harness
./diag.sh
```

Defaults: `qwen2.5:14b-instruct-q4_K_M`, `--num-ctx 4096`, slim doc set.
After the first answer:

```bash
kubectl -n rag exec deploy/ollama -- ollama ps
```

`PROCESSOR` must be **~100% GPU**. CPU/GPU split = still too much ctx/docs.

Optional port-forward yourself first; otherwise the harness starts one:

```bash
kubectl -n rag port-forward svc/ollama 11434:11434
./diag.sh --host http://127.0.0.1:11434
```

Larger standing docs (slower prefill): `./diag.sh --full-docs`  
Every `.md` in the folder: `./diag.sh --all-docs`

## Which markdown to keep here

**Installed by default (core):** see list above.

**Add by hand when the topic matches** (copy into `/home/rag/diag-harness/`):

| Topic | From repo |
|---|---|
| Ingest / Node-RED | `auto/tuningingest.md`, `knowledge-repo/operations/runbook.md`, `knowledge-repo/operations/failure-modes.md` |
| Prep / video | `windows-client/docs/APPLIANCE-CONTRACT.md`, `docs/WP-PV1_Video_Appliance_Steps.md`, `docs/WP-GPU1_PrepGpu_Brief.md` |
| GPU / models | `docs/gpu-concurrency.md` |
| Flows | `auto/reload.md`, `auto/nodedeploy.md` |

**Do not dump** all of `docs/WP-*` — it fills `num_ctx` and drowns the model.

`README.md` is never sent to the model. **By default only the core set above is
loaded** (so a dump of `docs/` cannot blow `num_ctx`). Pass `--all-docs` to
include every other `*.md` in the directory (still capped to fit `--num-ctx`).

If answers come back as a single word like “I” / “The”, the context window is
overstuffed — use the core set only and keep `--num-ctx` modest.

## Model (16 GB)

Default: `qwen2.5:14b-instruct-q4_K_M` + `num_ctx=4096`.

Override: `--model …`, `/model …`, `DIAG_OLLAMA_MODEL=…`, `DIAG_NUM_CTX=…`

```bash
kubectl -n rag exec deploy/ollama -- ollama list
```

## REPL commands

| Command | Effect |
|---|---|
| `/help` | Cheat sheet |
| `/note …` | Observation (no LLM call) |
| `/read PATH` | Local file into session (no LLM call) |
| `/run …` | Shell command; stdout/stderr into session |
| `/docs` | List loaded markdown |
| `/reload` | Re-read markdown from this directory |
| `/history` | Turn count and size |
| `/clear` | Drop chat/notes; keep docs |
| `/save [file]` | Write `session.jsonl` here |
| `/load [file]` | Restore session |
| `/model name` | Switch Ollama model |
| `/quit` | Exit |

## Example

```text
$ cd /home/rag/diag-harness && python3 diag.py
diag> /note Belfast prep: token→upload ~34m; video.prepare 17.6s appliance
diag> /run kubectl -n rag get pods -o wide
diag> Why is ollama CrashLooping after deploy?
```
