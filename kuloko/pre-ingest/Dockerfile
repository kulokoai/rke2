FROM python:3.11-slim

WORKDIR /app

ENV PYTHONDONTWRITEBYTECODE=1 \
    PYTHONUNBUFFERED=1

COPY requirements.txt profiler.py server.py images.py ./

RUN pip install --no-cache-dir -r requirements.txt \
    && python -c "import fitz; print('PyMuPDF', fitz.pymupdf_version)"

EXPOSE 8090

CMD ["uvicorn", "server:app", "--host", "0.0.0.0", "--port", "8090"]
