#!/usr/bin/env bash
# =============================================================================
# Kuloko single-GPU mode-lock switcher.
#
#   ./mode.sh status                      show mode, GPU owner, queue depth
#   ./mode.sh serve  [--wait|--force]     GPU -> Ollama (LLM hot). Resting state.
#   ./mode.sh ingest [--wait|--force]     batch mode: retune Ollama for embedding.
#   ./mode.sh ingest --gpu-docling [...]  ALSO move Docling OCR onto the GPU.
#
# ONE physical GPU. The two phases never run at once, and this script *enforces*
# that: a flock guarantees two switches can't race (no double-allocation), and a
# drain/refuse policy stops you cutting over a live query or a half-finished
# batch. A state file records the active mode and survives reboots.
#
#   serve  : Docling CPU-only (card hidden from it); Ollama owns the GPU with the
#            14B chat model hot (OLLAMA_KEEP_ALIVE=30m). Queries are fast.
#   ingest : Ollama keeps only the tiny embed model resident (KEEP_ALIVE=0 unloads
#            the 14B chat model) so embedding batches get the card cleanly. By
#            default Docling stays on CPU — MEASURED: GPU-Docling gives no
#            ingest speedup on this box (the convert pipeline is ~96% CPU-bound;
#            see README "GPU mode-lock"). Add --gpu-docling to flip Docling to
#            CUDA anyway (real home: the dual-GPU future). When --gpu-docling is
#            on, OCR + embed co-reside on the 24 GB card and the lock guarantees
#            the heavy chat model is NOT generating alongside them.
#
# Drain/refuse policy (override with --force, or block with --wait):
#   -> ingest : refuse while a query is generating on the GPU. We watch GPU
#               utilisation and only cut over after a sustained quiet window, so
#               an in-flight answer is never interrupted (and the chat model is
#               not yanked mid-stream when we unload it).
#   -> serve  : refuse while an ingest batch is in flight — detected by files
#               still queued under rag-files/pending* OR a busy GPU. --wait
#               blocks until the queue drains and the card goes quiet.
# =============================================================================
set -euo pipefail
cd "$(dirname "$0")"
export COMPOSE_PROJECT_NAME=kuloko

STATE_FILE=".mode.state"
LOCK_FILE=".mode.lock"

# Tunables (env-overridable).
GPU_QUIET_PCT="${GPU_QUIET_PCT:-12}"        # util% at/below which the GPU is "quiet"
GPU_QUIET_SAMPLES="${GPU_QUIET_SAMPLES:-4}" # consecutive quiet samples required
GPU_SAMPLE_SECS="${GPU_SAMPLE_SECS:-1}"
DRAIN_TIMEOUT="${DRAIN_TIMEOUT:-180}"       # max seconds to wait in --wait mode
HEALTH_TIMEOUT="${HEALTH_TIMEOUT:-300}"     # max seconds to wait for docling healthy
SHARED_PENDING_GLOBS=( "rag-files/pending" "rag-files/pending-code" )

# ── helpers ──────────────────────────────────────────────────────────────────
log() { printf '%s\n' "$*"; }
die() { printf 'ERROR: %s\n' "$*" >&2; exit 1; }

read_state() {  # sets PLACEMENT / MODE / GPU_DOCLING_ACTIVE from state, w/ fallbacks
  PLACEMENT=clean; MODE=serve; GPU_DOCLING_ACTIVE=0
  if [[ -f "$STATE_FILE" ]]; then
    # shellcheck disable=SC1090
    source "$STATE_FILE"
  elif docker port kuloko-caddy 2>/dev/null | grep -q 8443; then
    PLACEMENT=alongside
  fi
}

write_state() {  # placement mode gpu_docling
  cat > "$STATE_FILE" <<EOF
# Written by mode.sh / deploy.sh — current single-GPU mode-lock state.
PLACEMENT=$1
MODE=$2
GPU_DOCLING_ACTIVE=$3
TS="$(date -u +%Y-%m-%dT%H:%M:%SZ)"
EOF
}

compose_files() {  # mode placement gpu_docling  ->  -f args
  local mode="$1" placement="$2" gpu_docling="$3"
  local f=(-f docker-compose.yml)
  [[ "$placement" == "alongside" ]] && f+=(-f docker-compose.alongside.yml)
  if [[ "$mode" == "ingest" ]]; then
    f+=(-f docker-compose.ingest.yml)
    [[ "$gpu_docling" == "1" ]] && f+=(-f docker-compose.docling-gpu.yml)
  fi
  printf '%s\n' "${f[@]}"
}

gpu_util() {
  nvidia-smi --query-gpu=utilization.gpu --format=csv,noheader,nounits 2>/dev/null \
    | head -1 | tr -dc '0-9' || echo 0
}

pending_count() {  # files queued for ingestion (batch-in-flight signal)
  local n=0 g c
  for g in "${SHARED_PENDING_GLOBS[@]}"; do
    c="$(docker exec kuloko-node-red sh -c "find /mnt/data/shared/$g -type f 2>/dev/null | wc -l" 2>/dev/null || echo 0)"
    n=$((n + c))
  done
  echo "$n"
}

gpu_quiet_window() {  # 0 once GPU stays quiet for N samples; honour --wait/--force
  local label="$1" deadline=$(( SECONDS + DRAIN_TIMEOUT )) u
  while :; do
    local quiet=0
    for ((i=0; i<GPU_QUIET_SAMPLES; i++)); do
      u="$(gpu_util)"
      if (( u <= GPU_QUIET_PCT )); then quiet=$((quiet+1)); else quiet=0; fi
      sleep "$GPU_SAMPLE_SECS"
    done
    (( quiet >= GPU_QUIET_SAMPLES )) && return 0
    if [[ "$WAIT" == "1" ]] && (( SECONDS < deadline )); then
      log "    GPU busy (${u}% util) — ${label} drain waiting…"; continue
    fi
    return 1
  done
}

wait_healthy() {  # wait for a compose service health=healthy
  local svc="$1" deadline=$(( SECONDS + HEALTH_TIMEOUT )) cid h
  while (( SECONDS < deadline )); do
    cid="$(docker compose "${FILES[@]}" ps -q "$svc" 2>/dev/null)"
    if [[ -n "$cid" ]]; then
      h="$(docker inspect -f '{{.State.Health.Status}}' "$cid" 2>/dev/null || echo unknown)"
      [[ "$h" == "healthy" ]] && return 0
    fi
    sleep 3
  done
  return 1
}

# ── status ───────────────────────────────────────────────────────────────────
cmd_status() {
  read_state
  local docling_dev owner pend util mem
  docling_dev="$(docker exec kuloko-docling printenv DOCLING_DEVICE 2>/dev/null || true)"
  [[ -z "$docling_dev" ]] && docling_dev="cpu"
  if [[ "$docling_dev" == "cuda" ]]; then owner="Docling(OCR)+Ollama(embed)"; else owner="Ollama(LLM+embed)"; fi
  pend="$(pending_count 2>/dev/null || echo '?')"
  util="$(gpu_util)"; mem="$(nvidia-smi --query-gpu=memory.used --format=csv,noheader 2>/dev/null | head -1)"
  log "Mode:         $MODE   (placement: $PLACEMENT,  gpu-docling: $GPU_DOCLING_ACTIVE)"
  log "GPU owner:    $owner"
  log "Docling dev:  $docling_dev"
  log "Ollama res:   $(docker exec kuloko-ollama ollama ps 2>/dev/null | tail -n +2 | awk '{print $1}' | paste -sd, - || echo '-')"
  log "GPU now:      ${util}% util, ${mem} used"
  log "Ingest queue: $pend file(s) pending"
}

# ── switch ───────────────────────────────────────────────────────────────────
cmd_switch() {
  local target="$1"
  read_state
  local want_gpu_docling=0
  [[ "$target" == "ingest" && "$GPU_DOCLING" == "1" ]] && want_gpu_docling=1

  if [[ "$MODE" == "$target" && "$GPU_DOCLING_ACTIVE" == "$want_gpu_docling" ]]; then
    log "Already in '$target' mode (gpu-docling: $want_gpu_docling). Nothing to do."
    return 0
  fi

  # Drain / refuse policy ------------------------------------------------------
  if [[ "$FORCE" == "1" ]]; then
    log "==> --force: skipping drain checks."
  elif [[ "$target" == "ingest" ]]; then
    log "==> Entering ingest: ensuring no query is generating on the GPU…"
    gpu_quiet_window "ingest" || die "GPU still busy (a query is in flight). Re-run with --wait to block, or --force to override."
  else
    log "==> Entering serve: ensuring the ingest batch has drained…"
    local pend; pend="$(pending_count)"
    if (( pend > 0 )); then
      if [[ "$WAIT" == "1" ]]; then
        local deadline=$(( SECONDS + DRAIN_TIMEOUT ))
        while (( pend > 0 )) && (( SECONDS < deadline )); do
          log "    $pend file(s) still queued — waiting…"; sleep 5; pend="$(pending_count)"
        done
      fi
      (( pend > 0 )) && die "$pend file(s) still queued for ingestion. Re-run with --wait, or --force to checkpoint here."
    fi
    gpu_quiet_window "serve" || die "GPU still busy (Docling mid-conversion). Re-run with --wait or --force."
  fi

  # Perform the switch (only the two GPU services are recreated) ----------------
  mapfile -t FILES < <(compose_files "$target" "$PLACEMENT" "$want_gpu_docling")
  if [[ "$want_gpu_docling" == "1" ]]; then
    docker image inspect kuloko-docling-gpu:latest >/dev/null 2>&1 \
      || die "kuloko-docling-gpu:latest not built. Run: docker compose ${FILES[*]} build docling"
  fi
  log "==> Switching ${MODE} -> ${target} (gpu-docling: $want_gpu_docling)…"
  docker compose "${FILES[@]}" up -d --no-build docling ollama

  # Keep the pre-ingest router in step with the lock. node-red reads
  # GPU_DOCLING_ACTIVE once at start: scanned-doc OCR defaults to CPU Docling and
  # only uses the GPU pod when this flag is 1 (COMPARISON.md — GPU gives no
  # speedup, so it's opt-in). Recreate node-red ONLY when the flag actually
  # flips, so ordinary serve<->ingest switches don't bounce the flow engine.
  if [[ "$GPU_DOCLING_ACTIVE" != "$want_gpu_docling" ]]; then
    log "==> gpu-docling flag $GPU_DOCLING_ACTIVE -> $want_gpu_docling: recreating node-red so its OCR router follows the lock…"
    GPU_DOCLING_ACTIVE="$want_gpu_docling" docker compose "${FILES[@]}" up -d --no-build node-red
  fi

  log "==> Waiting for Docling to report healthy…"
  if wait_healthy docling; then log "    Docling healthy."; else log "    WARNING: Docling not healthy within ${HEALTH_TIMEOUT}s — check 'docker logs kuloko-docling'."; fi

  write_state "$PLACEMENT" "$target" "$want_gpu_docling"
  log "==> Now in '$target' mode (placement: $PLACEMENT, gpu-docling: $want_gpu_docling)."
  if [[ "$target" == "ingest" ]]; then
    [[ "$want_gpu_docling" == "1" ]] && log "    GPU -> Docling OCR + Ollama embed. Run your batch, then: ./mode.sh serve" \
                                     || log "    Ollama retuned for embedding (Docling stays CPU). Run your batch, then: ./mode.sh serve"
  else
    log "    GPU -> Ollama (LLM hot). Queries are fast again."
  fi
}

# ── arg parsing ──────────────────────────────────────────────────────────────
CMD="${1:-status}"; shift || true
WAIT=0; FORCE=0; GPU_DOCLING=0
for a in "$@"; do
  case "$a" in
    --wait)        WAIT=1 ;;
    --force)       FORCE=1 ;;
    --gpu-docling) GPU_DOCLING=1 ;;
    *) die "Unknown flag: $a" ;;
  esac
done

case "$CMD" in
  status) cmd_status ;;
  serve|ingest)
    exec 9>"$LOCK_FILE"
    flock -n 9 || die "Another mode switch is in progress (lock held). Try again shortly."
    cmd_switch "$CMD"
    ;;
  -h|--help|help) sed -n '2,46p' "$0" | sed 's/^# \{0,1\}//' ;;
  *) die "Unknown command: $CMD (use: status | serve | ingest)" ;;
esac
