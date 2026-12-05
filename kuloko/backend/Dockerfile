# kuloko-api — FastAPI control plane (pre-ingest sidecar pattern: slim image,
# healthcheck in compose, internal network only, no host ports).
FROM python:3.12-slim

WORKDIR /app

ENV PYTHONDONTWRITEBYTECODE=1 \
    PYTHONUNBUFFERED=1

COPY requirements.txt ./
RUN pip install --no-cache-dir -r requirements.txt

COPY alembic.ini ./
COPY alembic ./alembic
COPY kuloko_api ./kuloko_api

# UI-08: stamp the image so the About box can tell two deployments apart
# (kuloko_api/build_info.py). The id is KULOKO_BUILD_ID when the deploy passes
# one, else a hash of the API source + migrations — so it changes exactly when
# the code does, with no deploy-script change. The date is when this layer was
# built; an unchanged source reuses the cached layer and keeps its date.
ARG KULOKO_BUILD_ID=
RUN KULOKO_BUILD_ID="$KULOKO_BUILD_ID" python -c "import datetime, hashlib, json, os, pathlib; h = hashlib.sha256(); files = sorted(list(pathlib.Path('kuloko_api').rglob('*.py')) + list(pathlib.Path('alembic').rglob('*.py'))); [h.update(str(p).encode() + p.read_bytes()) for p in files]; json.dump({'id': os.environ.get('KULOKO_BUILD_ID') or 'src-' + h.hexdigest()[:10], 'date': datetime.datetime.now(datetime.timezone.utc).isoformat(timespec='seconds')}, open('build-stamp.json', 'w'))"

EXPOSE 8000

# The API container runs this CMD as the kuloko_api DB role. Migrations run in
# the one-shot kuloko-api-migrate service (same image, command: alembic
# upgrade head) with admin credentials the API container never receives.
CMD ["uvicorn", "kuloko_api.main:app", "--host", "0.0.0.0", "--port", "8000"]
