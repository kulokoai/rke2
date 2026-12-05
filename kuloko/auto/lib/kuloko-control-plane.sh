#!/usr/bin/env bash
# kuloko-api control plane on RKE2/k3s (sourced by auto/deploy.sh).
#
# kuloko-api = FastAPI auth / RBAC / audit / query+ingest gateway. The kuloko UI
# logs in through it (POST /api/auth/login); without it every login 404s.
# Everything here is idempotent: safe to re-run on a fresh box or a live stack.
#
# Requires (set by deploy.sh before sourcing/calling): REPO_ROOT, SCRIPT_DIR,
# kubectl, openssl, and build_import_k3s_image (lib/k3s-local-image.sh via cluster-runtime).
#
# Optional site overrides (auto/custom.conf or env):
#   KULOKO_ADMIN_USERNAME   first admin account name            (default: admin)
#   KULOKO_ADMIN_PASSWORD   first admin password, min 12 chars  (default: random,
#                           printed ONCE to this terminal). First login forces a
#                           password change either way. Only used when no admin
#                           exists yet; never printed, never stored by deploy.sh.
#   RERANKER_ENABLED=0      skip the reranker sidecar (retrieval fails open)
#   KULOKO_API_PREBUILT_TAR / RERANKER_PREBUILT_TAR   offline image tars

KULOKO_NS="rag"
KULOKO_SECRET="kuloko-secrets"

# shellcheck source=inventory-db.sh
source "$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)/inventory-db.sh"

# True when Postgres has already been initialized on the host volume.
# A new password would not replace the one stored in that data directory.
_postgres_data_initialized() {
  local dir="${RAG_DATA_ROOT:-/mnt/data}/postgres"
  if [[ -f "${dir}/PG_VERSION" ]]; then
    return 0
  fi
  sudo -n test -f "${dir}/PG_VERSION" 2>/dev/null
}

# Legacy postgres, not kuloko-db. The site manifest is intentionally gitignored.
# An existing complete secret is kept. A new data directory gets a generated
# secret. An initialized data directory with no secret is left unchanged.
# The password is never printed.
rag_ensure_postgres_secret() {
  local manifest="$1" state pass
  if [[ -f "$manifest" ]]; then
    kubectl -n rag apply -f "$manifest" || return 1
  fi
  if ! state="$(kubectl -n rag get secret rag-secrets --ignore-not-found \
      -o 'go-template={{.metadata.name}}:{{if and .data (index .data "POSTGRES_USER") (index .data "POSTGRES_PASSWORD") (index .data "POSTGRES_DB")}}ready{{else}}incomplete{{end}}')"; then
    echo "  ERROR: could not check rag/rag-secrets. Check Kubernetes access before retrying."
    return 1
  fi
  if [[ "$state" == "rag-secrets:ready" ]]; then
    echo "  rag-secrets ready (existing credentials retained)."
    return 0
  fi
  if [[ -n "$state" ]]; then
    echo "  ERROR: rag-secrets exists but is missing POSTGRES_USER, POSTGRES_PASSWORD, or POSTGRES_DB."
    echo "  Existing values were not changed."
    return 1
  fi
  if _postgres_data_initialized; then
    echo "  ERROR: Postgres data already exists under ${RAG_DATA_ROOT:-/mnt/data}/postgres but rag-secrets is missing."
    echo "  A new password would not match that database. Restore the original secret; nothing was generated."
    return 1
  fi
  pass="$(openssl rand -hex 32)"
  kubectl -n rag create secret generic rag-secrets \
    --from-literal=POSTGRES_USER=kuloko \
    --from-literal=POSTGRES_PASSWORD="$pass" \
    --from-literal=POSTGRES_DB=rag \
    --dry-run=client -o yaml | kubectl apply -f - >/dev/null
  unset pass
  echo "  rag-secrets created for a new Postgres database (user kuloko, database rag). Password was not printed."
}

# Read one key of a Secret (decoded). Prints nothing if absent.
_kuloko_secret_get() {
  kubectl -n "$KULOKO_NS" get secret "$1" -o "jsonpath={.data.$2}" 2>/dev/null | base64 -d 2>/dev/null || true
}

# Create/extend kuloko-secrets WITHOUT ever rotating an existing value:
# TOTP enrolments are encrypted with KULOKO_TOTP_ENC_KEY, so it must be stable.
kuloko_ensure_secrets() {
  echo "[2e-b/8] Control-plane secrets (${KULOKO_SECRET}; existing values are never rotated)..."
  local su ap rp tk sd
  local ir il
  su="$(_kuloko_secret_get "$KULOKO_SECRET" KULOKO_PG_SUPER_PASSWORD)"
  ap="$(_kuloko_secret_get "$KULOKO_SECRET" KULOKO_PG_APP_PASSWORD)"
  rp="$(_kuloko_secret_get "$KULOKO_SECRET" KULOKO_REDIS_PASSWORD)"
  tk="$(_kuloko_secret_get "$KULOKO_SECRET" KULOKO_TOTP_ENC_KEY)"
  sd="$(_kuloko_secret_get "$KULOKO_SECRET" KULOKO_STRUCTURED_DB_PASSWORD)"
  ir="$(_kuloko_secret_get "$KULOKO_SECRET" KULOKO_INVENTORY_READER_PASSWORD)"
  il="$(_kuloko_secret_get "$KULOKO_SECRET" KULOKO_INVENTORY_LOADER_PASSWORD)"
  [[ -n "$su" ]] || su="$(openssl rand -hex 32)"
  [[ -n "$ap" ]] || ap="$(openssl rand -hex 32)"
  [[ -n "$rp" ]] || rp="$(openssl rand -hex 32)"
  # Fernet key: urlsafe base64 of 32 random bytes.
  [[ -n "$tk" ]] || tk="$(openssl rand -base64 32 | tr '+/' '-_' | tr -d '\n')"
  # Optional external-DB password: keep an existing secret value; seed once
  # from the deploy env (never from tracked custom.conf).
  [[ -n "$sd" ]] || sd="${KULOKO_STRUCTURED_DB_PASSWORD:-}"
  # Appliance inventory DB roles (second database on kuloko-db) — stable once set.
  [[ -n "$ir" ]] || ir="$(openssl rand -hex 24)"
  [[ -n "$il" ]] || il="$(openssl rand -hex 24)"
  local -a secret_args=(
    --from-literal=KULOKO_PG_SUPER_PASSWORD="$su"
    --from-literal=KULOKO_PG_APP_PASSWORD="$ap"
    --from-literal=KULOKO_REDIS_PASSWORD="$rp"
    --from-literal=KULOKO_TOTP_ENC_KEY="$tk"
    --from-literal=KULOKO_INVENTORY_READER_PASSWORD="$ir"
    --from-literal=KULOKO_INVENTORY_LOADER_PASSWORD="$il"
  )
  if [[ -n "$sd" ]]; then
    secret_args+=(--from-literal=KULOKO_STRUCTURED_DB_PASSWORD="$sd")
  fi
  kubectl -n "$KULOKO_NS" create secret generic "$KULOKO_SECRET" \
    "${secret_args[@]}" \
    --dry-run=client -o yaml | kubectl apply -f - >/dev/null
  echo "  ${KULOKO_SECRET} ready."
}

# Build + import kuloko-api (and reranker) images into cluster containerd.
kuloko_build_images() {
  echo "[2c-d/8] Building control-plane images (kuloko-api:latest, reranker:latest)..."
  if [[ ! -f "$REPO_ROOT/backend/Dockerfile" ]] && [[ -z "${KULOKO_API_PREBUILT_TAR:-}" ]]; then
    echo "  ERROR: backend/Dockerfile not found at $REPO_ROOT/backend (git pull?)."
    return 1
  fi
  # No tar fallback: an old kuloko-api tar silently drops the face queue.
  build_import_k3s_image "$REPO_ROOT/backend" "kuloko-api:latest" "${KULOKO_API_PREBUILT_TAR:-}" 1 0 || return 1
  if [[ "${RERANKER_ENABLED:-1}" != "0" ]]; then
    build_import_k3s_image "$REPO_ROOT/reranker" "reranker:latest" "${RERANKER_PREBUILT_TAR:-}" 1 1 || return 1
  else
    echo "  RERANKER_ENABLED=0 — skipping reranker image build."
  fi
}

# Name of one Running, non-terminating pod for app=$1 (empty if none).
_kuloko_live_pod() {
  kubectl -n "$KULOKO_NS" get pod -l "app=$1" --field-selector=status.phase=Running --no-headers \
    -o custom-columns=NAME:.metadata.name,DEL:.metadata.deletionTimestamp 2>/dev/null \
    | awk '$2=="<none>"{print $1; exit}'
}

# _kuloko_exec_retry APP STDIN_TEXT CMD...
# `kubectl exec deploy/X` can resolve a pod the kubelet no longer knows right
# after a rollout/k3s restart ("unable to upgrade connection: pod does not
# exist"). Resolve a live pod ourselves and retry. STDIN_TEXT goes to the
# command's stdin (keeps secrets out of argv / `ps`).
_kuloko_exec_retry() {
  local app="$1" input="$2" attempt pod
  shift 2
  for attempt in 1 2 3 4 5 6; do
    kubectl -n "$KULOKO_NS" wait --for=condition=Ready pod -l "app=${app}" --timeout=60s >/dev/null 2>&1 || true
    pod="$(_kuloko_live_pod "$app")"
    if [[ -n "$pod" ]] && printf '%s\n' "$input" | kubectl -n "$KULOKO_NS" exec -i "$pod" -- "$@"; then
      return 0
    fi
    echo "  exec on app=${app} attempt ${attempt}/6 failed (pod=${pod:-none}); retrying in 5s..." >&2
    sleep 5
  done
  return 1
}

# Create/sync the kuloko_api login role (and keep kuloko_admin's password equal
# to the secret) so this works on a fresh data dir AND on pre-existing data.
kuloko_sync_db_role() {
  echo "  Syncing control-plane DB roles (kuloko_api / kuloko_admin)..."
  local ap su sql
  ap="$(_kuloko_secret_get "$KULOKO_SECRET" KULOKO_PG_APP_PASSWORD)"
  su="$(_kuloko_secret_get "$KULOKO_SECRET" KULOKO_PG_SUPER_PASSWORD)"
  if [[ -z "$ap" || -z "$su" ]]; then
    echo "  ERROR: ${KULOKO_SECRET} is missing DB passwords."
    return 1
  fi
  # Passwords reach psql via stdin as \set lines (single quotes doubled).
  sql="\\set app_pw '${ap//\'/\'\'}'
\\set super_pw '${su//\'/\'\'}'
SELECT format('CREATE ROLE kuloko_api LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE PASSWORD %L', :'app_pw')
 WHERE NOT EXISTS (SELECT FROM pg_roles WHERE rolname = 'kuloko_api') \\gexec
SELECT format('ALTER ROLE kuloko_api WITH LOGIN PASSWORD %L', :'app_pw') \\gexec
SELECT format('ALTER ROLE kuloko_admin WITH PASSWORD %L', :'super_pw') \\gexec
GRANT CONNECT ON DATABASE kuloko TO kuloko_api;
GRANT USAGE ON SCHEMA public TO kuloko_api;"
  if ! _kuloko_exec_retry kuloko-db "$sql" psql -U kuloko_admin -d kuloko -v ON_ERROR_STOP=1 -q >/dev/null; then
    echo "  ERROR: could not sync kuloko-db roles — see: kubectl -n rag logs deploy/kuloko-db --tail=50"
    return 1
  fi
  echo "  OK: kuloko_api role present, passwords in sync with ${KULOKO_SECRET}."
}

# ── Alembic revision reconciliation ─────────────────────────────────────────
# `alembic upgrade head` aborts before touching anything when the database
# records a revision the built image does not contain ("Can't locate revision
# identified by 'NNNN'"). That happens when migrations were applied from a
# working tree that had revisions which were never committed — or were later
# removed: the schema is stamped with a revision the code no longer ships, and
# every subsequent deploy fails the same way until the two agree again.
#
# Nothing below fires unless the database is in exactly that state. A database
# at a revision the code DOES contain is left alone and migrates forward
# normally, and a fresh database (no alembic_version yet) is left to the Job.

# All checked-out migration scripts, CRs stripped. .gitattributes pins *.sh and
# *.conf to LF but not *.py, so a Windows checkout can leave CRLF in a migration
# and an anchored match would then silently find nothing.
_kuloko_migration_text() {
  local files=("$REPO_ROOT"/backend/alembic/versions/*.py)
  [[ -e "${files[0]}" ]] || return 0
  cat "${files[@]}" 2>/dev/null | tr -d '\r' || true
}

# Every revision id in the checked-out migration scripts.
_kuloko_code_revisions() {
  _kuloko_migration_text | sed -n 's/^revision = "\(.*\)"$/\1/p' | sort -u
}

# The head revision: the one no migration names as its down_revision, excluding
# the chain root — 0001 declares `down_revision = None`, so it is nobody's
# down_revision either and would otherwise read as a second head.
_kuloko_code_head() {
  _kuloko_migration_text | awk '
    /^revision = "/ {
      rev = $0; sub(/^revision = "/, "", rev); sub(/"$/, "", rev)
      revisions[rev] = 1; latest = rev
    }
    /^down_revision = "/ {
      down = $0; sub(/^down_revision = "/, "", down); sub(/"$/, "", down)
      downs[down] = 1
    }
    /^down_revision = None$/ { roots[latest] = 1 }
    END { for (r in revisions) if (!(r in downs) && !(r in roots)) print r }
  ' | sort | head -n 1
}

# The revision the control-plane database records ("" when there is none yet —
# a fresh database, or alembic_version does not exist).
_kuloko_db_revision() {
  local pod
  pod="$(_kuloko_live_pod kuloko-db)"
  [[ -n "$pod" ]] || return 0
  kubectl -n "$KULOKO_NS" exec "$pod" -- \
    psql -U kuloko_admin -d kuloko -tA -v ON_ERROR_STOP=1 \
    -c "SELECT version_num FROM alembic_version;" 2>/dev/null \
    | tr -d '[:space:]' || true
}

# Refuse — or, with KULOKO_MIGRATE_RECONCILE=1, repair — the one state that
# retrying the migrate Job cannot fix: a recorded revision the code lacks.
_kuloko_reconcile_alembic_version() {
  local head db_rev
  head="$(_kuloko_code_head)"
  if [[ -z "$head" ]]; then
    echo "  WARNING: could not read the code's Alembic head from backend/alembic/versions — skipping reconciliation."
    return 0
  fi
  db_rev="$(_kuloko_db_revision)"
  if [[ -z "$db_rev" ]]; then
    return 0                                   # fresh database: the Job creates it
  fi
  if grep -qx "$db_rev" <<<"$(_kuloko_code_revisions)"; then
    return 0                                   # known revision: migrate forward
  fi

  if [[ "${KULOKO_MIGRATE_RECONCILE:-0}" != "1" ]]; then
    echo ""
    echo "  ERROR: the control-plane database records Alembic revision '${db_rev}', which"
    echo "         the code being deployed does not contain (head: ${head})."
    echo "         'alembic upgrade head' cannot resolve it, so the migrate Job will fail on"
    echo "         every run until the two agree again."
    echo ""
    echo "  This means migrations were applied from a working tree that had revisions which"
    echo "  were never committed. Decide which is true for this box:"
    echo "    - the CODE is missing revisions that were applied (the schema really is at"
    echo "      ${db_rev}): restore those files under backend/alembic/versions/ and re-run the"
    echo "      deploy. This is the correct fix whenever the schema moved."
    echo "    - the schema already matches ${head} and '${db_rev}' is a stale stamp: re-run with"
    echo "      KULOKO_MIGRATE_RECONCILE=1 to re-stamp the database to ${head}."
    echo ""
    echo "  Confirm which case you are in before re-stamping:"
    echo "    kubectl -n ${KULOKO_NS} exec deploy/kuloko-db -- psql -U kuloko_admin -d kuloko -tAc \\"
    echo "      \"SELECT table_name FROM information_schema.tables WHERE table_schema='public' ORDER BY 1\""
    echo ""
    return 1
  fi

  # Re-stamping is the single-row write `alembic stamp ${head}` performs. It
  # changes NO schema, so it is only correct when the schema already matches
  # ${head} — the operator confirms that from the message above before opting in.
  echo "  KULOKO_MIGRATE_RECONCILE=1 — re-stamping alembic_version: ${db_rev} -> ${head}"
  if ! _kuloko_exec_retry kuloko-db \
      "UPDATE alembic_version SET version_num = '${head}';" \
      psql -U kuloko_admin -d kuloko -v ON_ERROR_STOP=1 -q >/dev/null; then
    echo "  ERROR: could not re-stamp alembic_version — is the schema really at ${head}?"
    return 1
  fi
  echo "  OK: alembic_version is now ${head} (no schema change)."
}

_kuloko_job_logs() {
  kubectl -n "$KULOKO_NS" logs "job/$1" --tail=60 2>/dev/null || true
}

# [4b/8] kuloko-db + redis + role sync + Alembic migrations.
kuloko_deploy_data() {
  echo "[4b/8] Control-plane data services (kuloko-db, redis) + migrations..."
  kubectl apply -f "$SCRIPT_DIR/18-kuloko-data.yaml"
  kubectl -n "$KULOKO_NS" rollout status deployment/kuloko-db --timeout=600s
  kubectl -n "$KULOKO_NS" rollout status deployment/redis --timeout=300s
  kuloko_sync_db_role || return 1
  kuloko_ensure_inventory_db || return 1
  _kuloko_reconcile_alembic_version || return 1
  echo "  Running Alembic migrations (kuloko-api-migrate), including document_tags..."
  kubectl -n "$KULOKO_NS" delete job kuloko-api-migrate --ignore-not-found >/dev/null
  kubectl apply -f "$SCRIPT_DIR/19c-job-kuloko-migrate.yaml"
  if ! kubectl -n "$KULOKO_NS" wait --for=condition=complete job/kuloko-api-migrate --timeout=300s; then
    echo "  ERROR: kuloko-api-migrate did not complete. Logs:"
    _kuloko_job_logs kuloko-api-migrate
    return 1
  fi
  echo "  OK: control-plane schema at head."
}

# [5b/8] classified Qdrant collections, reranker, kuloko-api.
kuloko_deploy_api() {
  echo "[5b/8] Control plane: classified Qdrant collections, reranker, kuloko-api..."
  local init_script="$REPO_ROOT/compose/init/qdrant-classified-init.sh"
  if [[ ! -f "$init_script" ]]; then
    echo "  ERROR: $init_script not found (git pull?)."
    return 1
  fi
  kubectl -n "$KULOKO_NS" create configmap qdrant-classified-init \
    --from-file=qdrant-classified-init.sh="$init_script" \
    --dry-run=client -o yaml | kubectl apply -f - >/dev/null
  kubectl -n "$KULOKO_NS" delete job qdrant-classified-init --ignore-not-found >/dev/null
  kubectl apply -f "$SCRIPT_DIR/19b-job-qdrant-classified-init.yaml"
  if ! kubectl -n "$KULOKO_NS" wait --for=condition=complete job/qdrant-classified-init --timeout=300s; then
    echo "  ERROR: qdrant-classified-init did not complete. Logs:"
    _kuloko_job_logs qdrant-classified-init
    return 1
  fi

  local faces_script="$REPO_ROOT/compose/init/qdrant-faces-init.sh"
  if [[ ! -f "$faces_script" ]]; then
    echo "  ERROR: $faces_script not found (git pull?)."
    return 1
  fi
  kubectl -n "$KULOKO_NS" create configmap qdrant-faces-init \
    --from-file=qdrant-faces-init.sh="$faces_script" \
    --dry-run=client -o yaml | kubectl apply -f - >/dev/null
  kubectl -n "$KULOKO_NS" delete job qdrant-faces-init --ignore-not-found >/dev/null
  kubectl apply -f "$SCRIPT_DIR/19d-job-qdrant-faces-init.yaml"
  if ! kubectl -n "$KULOKO_NS" wait --for=condition=complete job/qdrant-faces-init --timeout=300s; then
    echo "  ERROR: qdrant-faces-init did not complete. Logs:"
    _kuloko_job_logs qdrant-faces-init
    return 1
  fi

  echo "  Deploying OpenCV face recognition (opencv-face)..."
  kubectl apply -f "$SCRIPT_DIR/17c-opencv-face.yaml"
  # imagePullPolicy: Never. A pod already sitting in ErrImageNeverPull will
  # not look at containerd again until it is recreated.
  kubectl -n "$KULOKO_NS" rollout restart deployment/opencv-face >/dev/null
  if ! kubectl -n "$KULOKO_NS" rollout status deployment/opencv-face --timeout=1800s; then
    echo "  ERROR: opencv-face not ready."
    kubectl -n "$KULOKO_NS" get pods -l app=opencv-face -o wide 2>/dev/null || true
    kubectl -n "$KULOKO_NS" describe pods -l app=opencv-face 2>/dev/null | tail -n 40 || true
    kubectl -n "$KULOKO_NS" logs deploy/opencv-face --tail=80 2>/dev/null || true
    return 1
  fi

  if [[ "${RERANKER_ENABLED:-1}" != "0" ]]; then
    kubectl apply -f "$SCRIPT_DIR/18c-reranker.yaml"
    kubectl -n "$KULOKO_NS" rollout restart deployment/reranker >/dev/null
    if ! kubectl -n "$KULOKO_NS" rollout status deployment/reranker --timeout=600s; then
      echo "  WARNING: reranker not ready — retrieval fails open to the RRF order until it is."
    fi
  else
    echo "  RERANKER_ENABLED=0 — removing reranker (kuloko-api retrieval fails open)."
    kubectl -n "$KULOKO_NS" delete deployment/reranker service/reranker --ignore-not-found >/dev/null
  fi

  kubectl apply -f "$SCRIPT_DIR/18b-kuloko-api.yaml"
  kubectl -n "$KULOKO_NS" set env deployment/kuloko-api \
    KULOKO_FACE_VISION_MODEL="${IMAGE_VISION_MODEL:-qwen3-vl:4b-instruct}" \
    KULOKO_VIDEO_INGEST_ENABLED="${KULOKO_VIDEO_INGEST_ENABLED:-false}" \
    KULOKO_VIDEO_FACE_INDEX="${KULOKO_VIDEO_FACE_INDEX:-false}" \
    KULOKO_VIDEO_MAX_EXTRACTION_BYTES="${KULOKO_VIDEO_MAX_EXTRACTION_BYTES:-2147483648}" \
    KULOKO_PREP_TOKEN_TTL_SECONDS="${KULOKO_PREP_TOKEN_TTL_SECONDS:-900}" \
    KULOKO_STRUCTURED_DB_ENABLED="${KULOKO_STRUCTURED_DB_ENABLED:-false}" \
    KULOKO_STRUCTURED_DB_HOST="${KULOKO_STRUCTURED_DB_HOST:-127.0.0.1}" \
    KULOKO_STRUCTURED_DB_PORT="${KULOKO_STRUCTURED_DB_PORT:-5432}" \
    KULOKO_STRUCTURED_DB_NAME="${KULOKO_STRUCTURED_DB_NAME:-appdb}" \
    KULOKO_STRUCTURED_DB_USER="${KULOKO_STRUCTURED_DB_USER:-reader}" \
    KULOKO_STRUCTURED_DB_SSLMODE="${KULOKO_STRUCTURED_DB_SSLMODE:-prefer}" \
    KULOKO_STRUCTURED_DB_ALLOWED_TABLES="${KULOKO_STRUCTURED_DB_ALLOWED_TABLES:-}" \
    KULOKO_STRUCTURED_DB_MAX_ROWS="${KULOKO_STRUCTURED_DB_MAX_ROWS:-500}" \
    KULOKO_STRUCTURED_DB_TIMEOUT_SECONDS="${KULOKO_STRUCTURED_DB_TIMEOUT_SECONDS:-30}" \
    KULOKO_STRUCTURED_DB_LLM_MODEL="${KULOKO_STRUCTURED_DB_LLM_MODEL:-${OLLAMA_CHAT_MODEL_CODE:-qwen2.5-coder:14b-instruct-q5_K_M}}" \
    --containers=kuloko-api >/dev/null
  # imagePullPolicy: Never — restart so a rebuilt kuloko-api:latest is picked up.
  kubectl -n "$KULOKO_NS" rollout restart deployment/kuloko-api >/dev/null
  if ! kubectl -n "$KULOKO_NS" rollout status deployment/kuloko-api --timeout=600s; then
    echo "  ERROR: kuloko-api rollout failed. Recent logs:"
    kubectl -n "$KULOKO_NS" logs deploy/kuloko-api --tail=80 2>/dev/null || true
    return 1
  fi
  echo "  OK: kuloko-api is up."
}

# WP-AC1 (AC1-δ): stamp document_name on every existing document chunk, so
# retrieval's Qdrant exclusion filter covers split pages too. Idempotent: it
# touches only chunks without the field, so after the first run it is a no-op.
# A failure does not stop the deploy: results stay correct (the post-filter is
# the authority), only the pushdown misses unstamped pages until it is re-run.
kuloko_backfill_document_name() {
  echo "  Stamping document_name on existing document chunks (WP-AC1)..."
  if ! _kuloko_exec_retry kuloko-api "" python -m kuloko_api.backfill_document_name; then
    echo "  WARNING: document_name backfill failed. Re-run:"
    echo "    kubectl -n $KULOKO_NS exec deploy/kuloko-api -- python -m kuloko_api.backfill_document_name"
  fi
}

# Create the first administrator exactly once. `bootstrap` refuses (exit 2) when
# an Administrators member exists — that is the idempotent "already done" path.
kuloko_bootstrap_admin() {
  echo "  Ensuring first administrator (kuloko_api.bootstrap)..."
  local user="${KULOKO_ADMIN_USERNAME:-admin}" pw="${KULOKO_ADMIN_PASSWORD:-}" pod out rc=0
  if [[ -n "$pw" && "${#pw}" -lt 12 ]]; then
    echo "  ERROR: KULOKO_ADMIN_PASSWORD must be at least 12 characters."
    return 1
  fi
  kubectl -n "$KULOKO_NS" wait --for=condition=Ready pod -l app=kuloko-api --timeout=120s >/dev/null 2>&1 || true
  pod="$(_kuloko_live_pod kuloko-api)"
  if [[ -z "$pod" ]]; then
    echo "  ERROR: no running kuloko-api pod to bootstrap the admin in."
    return 1
  fi
  if [[ -n "$pw" ]]; then
    # Password goes in via stdin and is exported only inside the pod's shell.
    out="$(printf '%s' "$pw" | kubectl -n "$KULOKO_NS" exec -i "$pod" -- sh -c \
      'KULOKO_BOOTSTRAP_PASSWORD="$(cat)"; export KULOKO_BOOTSTRAP_PASSWORD; exec python -m kuloko_api.bootstrap --username "$0"' \
      "$user" 2>&1)" || rc=$?
  else
    out="$(kubectl -n "$KULOKO_NS" exec "$pod" -- python -m kuloko_api.bootstrap --username "$user" 2>&1)" || rc=$?
  fi
  if [[ "$rc" -eq 0 ]]; then
    echo "  *** First administrator created ***"
    printf '%s\n' "$out" | sed 's/^/  /'
    echo "  Sign in at the UI as '${user}'. The first login forces a password change."
    if [[ -z "$pw" ]]; then
      echo "  (The temporary password above is shown ONCE. Set KULOKO_ADMIN_PASSWORD in auto/custom.conf to choose your own.)"
    fi
    return 0
  fi
  if [[ "$rc" -eq 2 ]] && grep -q 'REFUSED' <<<"$out"; then
    echo "  OK: an administrator already exists — bootstrap skipped."
    return 0
  fi
  echo "  ERROR: admin bootstrap failed (exit ${rc}):"
  printf '%s\n' "$out" | sed 's/^/    /'
  return 1
}

# Prove the login path end to end: kuloko-api healthy; Traefik routes /api to
# kuloko-api (401, not rag-ui's 404); and the UI is reachable (not Traefik's
# "no available server" when Middleware/ServersTransport were applied after
# the Services that reference them).
kuloko_smoke_test() {
  echo "[post-deploy] Verifying control plane (kuloko-api health + Traefik UI + /api)..."
  local health
  health="$(kubectl -n "$KULOKO_NS" exec deploy/kuloko-api -- python -c \
    "import urllib.request,sys; r=urllib.request.urlopen('http://127.0.0.1:8000/healthz',timeout=10); sys.stdout.write(r.read().decode())" 2>/dev/null || true)"
  if grep -q '"postgres":true' <<<"${health//[[:space:]]/}" && grep -q '"redis":true' <<<"${health//[[:space:]]/}"; then
    echo "  OK: kuloko-api /healthz — PostgreSQL and Redis reachable."
  else
    echo "  ERROR: kuloko-api /healthz not green: ${health:-<no response>}"
    kubectl -n "$KULOKO_NS" logs deploy/kuloko-api --tail=60 2>/dev/null || true
    return 1
  fi

  if ! command -v curl >/dev/null 2>&1; then
    echo "  WARNING: curl not found on this host — skipping the Traefik routing checks."
    return 0
  fi

  # Traefik must already see these before Services that annotate them are useful.
  if ! kubectl -n "$KULOKO_NS" get middleware.traefik.io/cors >/dev/null 2>&1 \
     || ! kubectl -n "$KULOKO_NS" get serverstransport.traefik.io/query-long-timeout >/dev/null 2>&1; then
    echo "  ERROR: Traefik Middleware/ServersTransport missing in namespace ${KULOKO_NS}."
    echo "    Re-apply: kubectl apply -f auto/30-ingress.yaml"
    return 1
  fi

  local code body i
  for i in 1 2 3 4 5 6 7 8 9 10 11 12; do
    code="$(curl -sk -o /dev/null -w '%{http_code}' --max-time 10 \
      -H 'X-Kuloko-Client: desktop' \
      --resolve query.rag.local:443:127.0.0.1 https://query.rag.local/api/auth/me 2>/dev/null || true)"
    [[ "$code" == "401" ]] && break
    sleep 5
  done
  if [[ "$code" == "401" ]]; then
    echo "  OK: https://query.rag.local/api/auth/me -> 401 (routed to kuloko-api; login will work)."
  else
    echo "  ERROR: https://query.rag.local/api/auth/me returned '${code:-no response}', expected 401."
    echo "    404 = Traefik is still sending /api to rag-ui: kubectl -n rag get ingress rag-ingress -o yaml"
    echo "    000 = Traefik not listening on 127.0.0.1:443: kubectl -n kube-system get svc traefik"
    echo "    502/503 = no available server — Middleware/ServersTransport or rag-ui not ready"
    return 1
  fi

  # UI path uses the same ServersTransport; /api alone can be green while / is not.
  for i in 1 2 3 4 5 6 7 8 9 10 11 12; do
    body="$(curl -sk --max-time 15 \
      --resolve query.rag.local:443:127.0.0.1 https://query.rag.local/login 2>/dev/null || true)"
    code="$(curl -sk -o /dev/null -w '%{http_code}' --max-time 15 \
      --resolve query.rag.local:443:127.0.0.1 https://query.rag.local/login 2>/dev/null || true)"
    if [[ "$code" == "200" ]] && ! grep -qi 'no available server' <<<"$body"; then
      echo "  OK: https://query.rag.local/login -> 200 (UI routed to rag-ui)."
      return 0
    fi
    sleep 5
  done
  echo "  ERROR: https://query.rag.local/login returned '${code:-no response}' (body may say no available server)."
  echo "    Ensure auto/30-ingress.yaml is applied before rag-ui/node-red/kuloko-api Services."
  echo "    Traefik: kubectl -n kube-system logs deploy/traefik --tail=40"
  return 1
}
