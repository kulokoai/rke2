#!/usr/bin/env bash
# Stage a deployable checkout for another host.
#
# Copies only what auto/deploy.sh needs to build images and apply manifests.
# Does NOT copy ui/node_modules, .git, docs, compose, desktop app, or offline
# mirror tarballs — the target still needs network (or prebuilt image tars)
# for base images and Ollama models.
#
# Usage (from a full kuloko checkout on the source machine):
#   bash auto/stage-installer.sh
#   bash auto/stage-installer.sh /mnt/installer
#   INSTALLER_DEST=/mnt/installer bash auto/stage-installer.sh
#
# On the target:
#   cd /mnt/installer
#   # create auto/02-secrets.yaml from the example if this is a new cluster
#   RAG_PROFILE=gpu-16gb ./auto/deploy.sh
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_ROOT="$(cd "$SCRIPT_DIR/.." && pwd)"
DEST="${1:-${INSTALLER_DEST:-/mnt/installer}}"

if [[ ! -f "$REPO_ROOT/auto/deploy.sh" ]]; then
  echo "ERROR: auto/deploy.sh not found under $REPO_ROOT" >&2
  exit 1
fi

if ! command -v rsync >/dev/null 2>&1; then
  echo "ERROR: rsync is required (apt install rsync)." >&2
  exit 1
fi

if [[ ! -d "$DEST" ]]; then
  echo "Creating $DEST ..."
  mkdir -p "$DEST" || {
    echo "ERROR: cannot create $DEST (need sudo? e.g. sudo mkdir -p $DEST && sudo chown \"\$USER\" $DEST)" >&2
    exit 1
  }
fi
if [[ ! -w "$DEST" ]]; then
  echo "ERROR: $DEST is not writable by $(id -un). Fix ownership, then re-run." >&2
  exit 1
fi

# Global excludes for every tree we copy.
RSYNC_EXCLUDES=(
  --exclude '.git/'
  --exclude 'node_modules/'
  --exclude '.next/'
  --exclude '__pycache__/'
  --exclude '*.pyc'
  --exclude '.pytest_cache/'
  --exclude '.venv/'
  --exclude 'venv/'
  --exclude 'dist/'
  --exclude 'coverage/'
  --exclude '*.egg-info/'
  --exclude '.DS_Store'
  --exclude 'session.jsonl'
  --exclude 'docs/run-logs/'
)

sync_tree() {
  local rel="$1"
  local src="$REPO_ROOT/$rel"
  local dst="$DEST/$rel"
  if [[ ! -e "$src" ]]; then
    echo "  ! missing $rel (skipped)"
    return 0
  fi
  mkdir -p "$(dirname "$dst")"
  # Trailing slash: copy contents into dst; --delete keeps dest matched to source.
  rsync -a --delete "${RSYNC_EXCLUDES[@]}" "$src"/ "$dst"/
  echo "  + $rel"
}

echo "Staging deploy tree"
echo "  from: $REPO_ROOT"
echo "  to:   $DEST"
echo

# Directories deploy.sh / its libs build from or apply.
sync_tree "auto"
sync_tree "appliance"
sync_tree "scripts"
sync_tree "backend"
sync_tree "ui"
sync_tree "docling"
sync_tree "pre-ingest"
sync_tree "sparse-embed"
sync_tree "face-recognition"
sync_tree "video-worker"
sync_tree "reranker"
sync_tree "offline"
# kuloko-video Dockerfile COPY windows-client/sidecar/* from repo root context.
sync_tree "windows-client/sidecar"

# Lightweight standing docs some ops scripts mention (optional, tiny).
for f in CLAUDE.md AGENTS.md; do
  if [[ -f "$REPO_ROOT/$f" ]]; then
    install -m 0644 "$REPO_ROOT/$f" "$DEST/$f"
    echo "  + $f"
  fi
done

# Marker so operators know this is a staged tree, not a full git clone.
{
  echo "Kuloko deploy installer stage"
  echo "sourced_from=$REPO_ROOT"
  echo "staged_at=$(date -u +%Y-%m-%dT%H:%M:%SZ)"
  if command -v git >/dev/null 2>&1 && git -C "$REPO_ROOT" rev-parse --short HEAD >/dev/null 2>&1; then
    echo "git_commit=$(git -C "$REPO_ROOT" rev-parse --short HEAD)"
    if ! git -C "$REPO_ROOT" diff --quiet 2>/dev/null; then
      echo "git_dirty=1"
    else
      echo "git_dirty=0"
    fi
  else
    echo "git_commit=unknown"
  fi
  echo
  echo "Run on the Ubuntu appliance host:"
  echo "  cd $DEST"
  echo "  # first install only: cp auto/02-secrets.yaml.example auto/02-secrets.yaml && edit"
  echo "  RAG_PROFILE=gpu-16gb ./auto/deploy.sh   # or gpu-24gb"
} >"$DEST/INSTALLER.txt"
echo "  + INSTALLER.txt"

# Ensure deploy entrypoint is executable after sync.
chmod +x "$DEST/auto/deploy.sh" "$DEST/auto/stage-installer.sh" 2>/dev/null || true
find "$DEST/auto" -name '*.sh' -type f -exec chmod +x {} + 2>/dev/null || true
find "$DEST/offline" -name '*.sh' -type f -exec chmod +x {} + 2>/dev/null || true

echo
if command -v du >/dev/null 2>&1; then
  echo "Staged size: $(du -sh "$DEST" | awk '{print $1}')"
fi
FILE_COUNT="$(find "$DEST" -type f | wc -l | tr -d ' ')"
echo "Staged files: $FILE_COUNT"
echo
echo "Done. On the target host:"
echo "  cd $DEST && RAG_PROFILE=gpu-16gb ./auto/deploy.sh"
echo "This stage is source only — base images and Ollama models still pull (or use offline/)."
