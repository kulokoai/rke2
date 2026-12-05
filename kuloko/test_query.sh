#!/bin/sh
EMBED=$(curl -s -X POST http://ollama:11434/api/embeddings -d '{"model":"nomic-embed-text","prompt":"KDC network switch firmware upgrade"}')
VEC=$(echo "$EMBED" | node -e "let d='';process.stdin.on('data',c=>d+=c);process.stdin.on('end',()=>console.log(JSON.stringify(JSON.parse(d).embedding)))")
echo "=== VECTOR LENGTH ==="
echo "$VEC" | node -e "let d='';process.stdin.on('data',c=>d+=c);process.stdin.on('end',()=>{const a=JSON.parse(d);console.log(a.length)})"
echo "=== QDRANT SEARCH RESULTS ==="
curl -s -X POST http://qdrant:6333/collections/rag-docs/points/search -H 'Content-Type: application/json' -d "{\"vector\":$VEC,\"limit\":3,\"with_payload\":true,\"with_vector\":false}"
echo ""
echo "=== DONE ==="
