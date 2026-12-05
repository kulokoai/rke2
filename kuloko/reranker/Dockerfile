FROM python:3.11-slim

WORKDIR /app

ENV PYTHONDONTWRITEBYTECODE=1 \
    PYTHONUNBUFFERED=1 \
    RERANKER_MODEL=Xenova/ms-marco-MiniLM-L-12-v2

COPY requirements.txt app.py ./

# Bake the model into the image at build time (sparse-embed pattern): the
# running container performs zero network egress — sovereignty rule.
RUN pip install --no-cache-dir -r requirements.txt \
    && python -c "from fastembed.rerank.cross_encoder import TextCrossEncoder; TextCrossEncoder(model_name='Xenova/ms-marco-MiniLM-L-12-v2')"

EXPOSE 8080

CMD ["uvicorn", "app:app", "--host", "0.0.0.0", "--port", "8080"]
