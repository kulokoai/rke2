#!/bin/bash

echo "=== Checking Node-RED logs for bottlenecks ==="
echo ""

# Get last 50 lines of Node-RED logs, filter for ingest progress
kubectl -n rag logs deployment/node-red --tail=50 | grep -E "\[ingest\]|\[embed\]|\[qdrant\]|Error|error|FAILED|timeout" | tail -20

echo ""
echo "=== Checking Ollama status ==="
kubectl -n rag exec deployment/ollama -- curl -s http://localhost:11434/api/tags | head -20

echo ""
echo "=== Checking Qdrant ==="
kubectl -n rag exec deployment/qdrant -- curl -s http://localhost:6333/collections/rag-docs | grep -E "points_count|status"

echo ""
echo "=== Checking Docling pod status ==="
kubectl -n rag get deployment docling -o wide
kubectl -n rag get pods -l app=docling
