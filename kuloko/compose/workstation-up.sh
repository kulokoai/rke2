#!/usr/bin/env bash
# =============================================================================
# Workstation stack, from a Windows checkout — the WSL half of
# compose\workstation-up.bat. NOT an appliance deploy (that is auto/deploy.sh
# on the Ubuntu server, CLAUDE.md §1).
#
#   bash workstation-up.sh <git bundle of HEAD, WSL path> [clean|alongside]
#
# 1. Checks the WSL prerequisites deploy.sh needs (docker via Docker Desktop's
#    WSL integration, node, git, openssl) and installs node/git/openssl with
#    apt if missing (asks for your Linux password once).
# 2. Copies the checkout's CURRENT COMMIT to ~/kuloko-ws on the WSL disk
#    (CLAUDE.md §2: never build from /mnt/c — the 9p mount is pathologically
#    slow). Uncommitted changes are NOT copied: commit first.
# 3. Runs compose/deploy.sh there.
# 4. Offers to create the first admin (bootstrap CLI: one-time password,
#    forced change and TOTP enrolment at first login — no default credentials).
# =============================================================================
set -euo pipefail

SRC="${1:?usage: workstation-up.sh <bundle path in WSL> [clean|alongside]}"
PLACEMENT="${2:-clean}"
DEST="$HOME/kuloko-ws"

echo "==> Prerequisites"
DOCKER_BIN="$(command -v docker || true)"
if [[ -z "$DOCKER_BIN" || "$DOCKER_BIN" == /mnt/* ]]; then
  cat <<'MSG'
ERROR: this Ubuntu has no Linux docker CLI (only Windows' docker.exe, or none).
Turn on Docker Desktop's WSL integration for Ubuntu:
  Docker Desktop -> Settings -> Resources -> WSL integration -> Ubuntu: ON -> Apply & restart
then run workstation-up.bat again.
MSG
  exit 1
fi
docker info >/dev/null 2>&1 || { echo "ERROR: docker is not answering. Is Docker Desktop running?"; exit 1; }
missing=()
command -v git >/dev/null     || missing+=(git)
command -v node >/dev/null    || missing+=(nodejs)
command -v openssl >/dev/null || missing+=(openssl)
if (( ${#missing[@]} )); then
  echo "    Installing: ${missing[*]} (sudo will ask for your Linux password)"
  sudo apt-get update -qq && sudo apt-get install -y -qq "${missing[@]}"
fi

echo "==> Copying the checkout's current commit to $DEST (WSL disk)"
# $SRC is a git bundle of the Windows checkout's HEAD (workstation-up.bat
# makes it: a worktree's .git file holds a Windows path WSL git can't follow).
if [[ ! -d "$DEST/.git" ]]; then
  git init -q "$DEST"
fi
git -C "$DEST" fetch -q "$SRC" HEAD
# ~/kuloko-ws is a disposable mirror of the Windows checkout: anything edited
# there by hand (e.g. files copied in for a quick UI rebuild) is discarded.
git -C "$DEST" -c advice.detachedHead=false checkout -q -f --detach FETCH_HEAD
git -C "$DEST" clean -q -fd -e compose/.env -e compose/.env.generated-unused -e compose/caddy/certs -e compose/.mode.state
echo "    $DEST is at $(git -C "$DEST" log -1 --oneline)"

echo "==> compose/deploy.sh $PLACEMENT serve"
cd "$DEST/compose"
chmod +x deploy.sh mode.sh 2>/dev/null || true
# MinIO's public images no longer exist and nothing reads MinIO: skip it
# (compose/docker-compose.nominio.yml). Set KULOKO_SKIP_MINIO=0 to try anyway.
export KULOKO_SKIP_MINIO="${KULOKO_SKIP_MINIO:-1}"
# deploy.sh builds kuloko-api and rag-ui only when NO image exists, so an image
# left by another checkout (same tags) would run instead of THIS code. Always
# rebuild those two here (cached: fast when nothing changed). Compose needs a
# .env to parse the file, so on a first run deploy.sh makes one first.
build_ours(){
  echo "==> Building kuloko-api and rag-ui from this checkout"
  local files=(-f docker-compose.yml)
  [[ "$KULOKO_SKIP_MINIO" == 1 ]] && files+=(-f docker-compose.nominio.yml)
  docker compose "${files[@]}" build kuloko-api rag-ui
}
if [[ -f .env ]]; then
  build_ours
  ./deploy.sh "$PLACEMENT" serve
else
  ./deploy.sh "$PLACEMENT" serve
  build_ours
  ./deploy.sh "$PLACEMENT" serve
fi
echo "    Running: $(docker exec kuloko-db psql -U kuloko_admin -d kuloko -tAc 'SELECT version_num FROM alembic_version' 2>/dev/null | tr -d '[:space:]') (migration), API level $(docker exec kuloko-api python -c 'from kuloko_api.build_info import API_LEVEL; print(API_LEVEL)' 2>/dev/null || echo '?')"

echo ""
read -r -p "Create the first admin now? (only needed once) [y/N] " yn
if [[ "${yn,,}" == y* ]]; then
  docker compose -p kuloko run --rm kuloko-api python -m kuloko_api.bootstrap
fi

PORT=""; [[ "$PLACEMENT" == "alongside" ]] && PORT=":8443"
cat <<MSG

==> Done. Open https://query.rag.local${PORT}/ in your browser.
    (Accept the self-signed certificate warning.)
    The first run also downloads the models (~20 GB) in the background;
    the screens work before that finishes, questions do not:
      wsl -d Ubuntu -- docker compose -p kuloko logs -f ollama-pull
    Stop the stack:  cd ~/kuloko-ws/compose && ./teardown.sh
MSG
