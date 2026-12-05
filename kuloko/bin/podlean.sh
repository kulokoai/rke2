#!/bin/bash
set -euo pipefail

NS="rag"

echo "Cleaning up Failed pods..."
kubectl -n "$NS" get pods --field-selector=status.phase=Failed -o name \
  | xargs -r kubectl -n "$NS" delete

echo "Cleaning up CrashLoopBackOff pods..."
kubectl -n "$NS" get pods \
  --no-headers \
  | awk '$4=="CrashLoopBackOff"{print "pod/"$1}' \
  | xargs -r kubectl -n "$NS" delete

echo "Cleaning up Evicted pods..."
kubectl -n "$NS" get pods \
  --no-headers \
  | awk '$3=="Evicted"{print "pod/"$1}' \
  | xargs -r kubectl -n "$NS" delete

echo "Cleaning up Completed pods..."
kubectl -n "$NS" get pods --field-selector=status.phase=Succeeded -o name \
  | xargs -r kubectl -n "$NS" delete

echo "Done."
