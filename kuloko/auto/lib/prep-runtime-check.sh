#!/usr/bin/env bash
# shellcheck shell=bash
# Sourced by auto/deploy.sh. Warns (never fails the deploy) when the
# workstation runtime published on this appliance does not carry the sidecar
# code being deployed.
#
# Why: the runtime is built on Windows and published by hand, separately from
# this script, so it can drift from the code. On 2026-11-06 a runtime built
# before the sidecar learned to put its bundled ffmpeg on PATH was still the
# published one; every clean workstation then failed to prepare video and
# silently handed it to the appliance (about 7x the appliance time). Nothing
# said the runtime was stale.
#
# build-prep-runtime.ps1 -Pieces records `sidecar_tree` (git's tree id of
# windows-client/sidecar) in manifest.json; this compares it with the tree in
# the checkout being deployed. Git's tree id ignores checkout line endings, so
# a Windows build and a Linux checkout agree.

PREP_RUNTIME_MANIFEST="${PREP_RUNTIME_MANIFEST:-/mnt/data/shared/rag-files/installer/runtime/manifest.json}"

check_workstation_runtime() {
  local repo_root="$1"
  local want published_id published_tree fields
  echo "[runtime] Workstation runtime (desktop document preparation)..."
  want="$(git -C "$repo_root" rev-parse HEAD:windows-client/sidecar 2>/dev/null || true)"

  if ! sudo test -f "$PREP_RUNTIME_MANIFEST"; then
    echo "  WARNING: no workstation runtime is published on this appliance."
    echo "    Desktops send every file unprepared, and the appliance does all the work."
    echo "    Build it on Windows: windows-client\\tools\\build-prep-runtime.ps1 -Pieces -FFmpeg <folder>"
    echo "    Publish it: auto/DEPLOY.md, \"Workstation runtime\"."
    return 0
  fi

  fields="$(sudo cat "$PREP_RUNTIME_MANIFEST" | python3 -c '
import json, sys
m = json.load(sys.stdin)
print(m.get("runtime_id") or "?", m.get("sidecar_tree") or "-")
' 2>/dev/null || true)"
  published_id="${fields%% *}"
  published_tree="${fields##* }"
  if [[ -z "$fields" ]]; then
    echo "  WARNING: the published runtime's manifest is unreadable: $PREP_RUNTIME_MANIFEST"
    return 0
  fi

  echo "  Published runtime: $published_id"
  if [[ -z "$want" ]]; then
    echo "  (This checkout has no windows-client/sidecar tree to compare with.)"
  elif [[ "$published_tree" == "-" ]]; then
    echo "  WARNING: this runtime does not record which sidecar code it carries (built before"
    echo "    deploy.sh checked), so it cannot be confirmed current. Rebuild and republish it"
    echo "    from this commit to be sure: build-prep-runtime.ps1 -Pieces, then auto/DEPLOY.md."
  elif [[ "$published_tree" != "$want" ]]; then
    echo "  WARNING: the published runtime carries different sidecar code from this deploy."
    echo "    published sidecar tree: $published_tree"
    echo "    this commit's tree:     $want"
    echo "    Workstations may fail to prepare files and send them to the appliance instead."
    echo "    Rebuild from this commit (build-prep-runtime.ps1 -Pieces) and republish it."
  else
    echo "  OK: the runtime carries this commit's sidecar code."
  fi
  return 0
}
