# Ingestion Backpressure Diagnosis

## Symptoms
- 8 PDFs loaded
- Only 1 processing at a time
- Bounces between "extracting" and "embedding" states
- Very slow (5% CPU)

## Likely Causes (in order of probability)

### 1. **INGEST_MAX_INFLIGHT limit hit**
- Default: 160 files max in flight simultaneously
- Each file counts as "in flight" from first read until final move to processed/
- With 8 files, this shouldn't be the issue UNLESS each is taking >25 minutes (the TTL)

### 2. **Embedding batch accumulation bottleneck**
- Node: `aaa001embedbatch` (accumulate embed 96)
- Batches chunks at 96 chunks per batch
- Config: `INGEST_EMBED_BATCH=96`, `INGEST_EMBED_BATCH_INTERVAL_SEC=0.5`
- Issue: If batches aren't flushing frequently enough, files queue up waiting for a full batch

### 3. **Ollama model unloading / swap**
- With 5% CPU, Ollama might be swapping models or waiting for GPU
- The embedding model (`nomic-embed-text`) might be swapped out when you pause
- Check: Is there only 1 GPU and it's time-sliced?

### 4. **Rate limiting**
- `rrr001ratelimit`: "60 files / 1s" — rate limits file polling
- `aaa001embedratelimit`: delay node between split and embed batching
- These might queue up slowly

### 5. **Qdrant upsert latency**
- Upserts to Qdrant might be slow, blocking the next file
- Check Qdrant logs / response times

## Recommendations

### Check Node-RED logs
```bash
kubectl -n rag logs -f deployment/node-red
```
Look for:
- `[ingest] poll` messages (how many files queued)
- `[ingest] read file` (starting to process)
- `accumulate embed` (batching progress)
- `qdrant upsert` (vector store write)
- Timeouts or errors

### Check if Ollama is bottlenecked
```bash
kubectl -n rag exec deploy/ollama -- curl http://localhost:11434/api/tags
```
- How long does it take to list models?
- Is the embedding model loaded?

### Check Qdrant
```bash
kubectl -n rag exec deploy/qdrant -- curl http://localhost:6333/collections/rag-docs
```
- Collection size, point count
- Any errors?

### Potential Quick Fixes

**1. Increase embedding batch flush frequency**
   - Current: 0.5s flush interval, 96 chunk batch size
   - PDFs might have <96 chunks per file, so batches wait 0.5s before flushing
   - Reduce interval: `INGEST_EMBED_BATCH_INTERVAL_SEC=0.1` (more frequent flushes)

**2. Reduce batch size**
   - Current: 96 chunks per batch
   - Smaller batches flush faster: `INGEST_EMBED_BATCH=24`
   - Trade-off: slightly less efficient embedding calls, but faster throughput

**3. Check rate limiting**
   - `INGEST_MAX_FILES_PER_POLL=400` (default) might be too low?
   - Increase if you want more parallel files

**4. Verify GPU isn't the bottleneck**
   - If time-sliced GPU is splitting Ollama/Docling, document parsing might be slower than embedding
   - Check: `kubectl -n rag exec deploy/docling -- nvidia-smi` (if using GPU)
   - Or: `kubectl -n rag logs deploy/docling-cpu` (if CPU fallback is being used)

## Root Cause Most Likely

Given 5% CPU and "bouncing" between states, I suspect:
- **Embedding batch accumulation** — files are chunked, but chunks wait in the embedding queue for a batch to fill up (96 chunks) or timeout (0.5s)
- **OR** — Ollama is slow to load the embedding model on each request (model swap overhead)

## Next Steps

1. Check Node-RED logs for flow of `[ingest]` messages
2. Check Ollama is responding quickly: `curl http://ollama:11434/api/embeddings` with a test request
3. If Ollama slow: increase `OLLAMA_KEEP_ALIVE` to keep model loaded longer
4. If batch bottleneck: reduce `INGEST_EMBED_BATCH_INTERVAL_SEC` to 0.1s
