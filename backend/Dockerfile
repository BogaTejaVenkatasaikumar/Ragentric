# Ragentric Backend — Production Multi-Stage Image
FROM python:3.12-slim AS builder

ENV PYTHONDONTWRITEBYTECODE=1 \
    PYTHONUNBUFFERED=1 \
    PIP_NO_CACHE_DIR=1

WORKDIR /build
RUN apt-get update && apt-get install -y --no-install-recommends build-essential libpq-dev && rm -rf /var/lib/apt/lists/*

COPY requirements.txt .
RUN pip install --prefix=/install -r requirements.txt

FROM python:3.12-slim AS runtime

ENV PYTHONDONTWRITEBYTECODE=1 \
    PYTHONUNBUFFERED=1 \
    APP_ENV=production \
    OMP_NUM_THREADS=1 \
    MKL_NUM_THREADS=1 \
    TOKENIZERS_PARALLELISM=false

RUN apt-get update && apt-get install -y --no-install-recommends libpq5 curl && rm -rf /var/lib/apt/lists/* \
    && useradd --create-home --shell /bin/bash ragentric

WORKDIR /app
COPY --from=builder /install /usr/local
# Pre-bake all-MiniLM-L6-v2 ONNX model (~83 MB) matching Neon document_chunks embeddings (zero PyTorch needed)
RUN mkdir -p /app/.onnx_models/all-MiniLM-L6-v2 /app/.embeddings_cache /app/.flashrank_cache /app/.uploads \
    && curl -fsSL https://chroma-onnx-models.s3.amazonaws.com/all-MiniLM-L6-v2/onnx.tar.gz \
       | tar -xz -C /app/.onnx_models/all-MiniLM-L6-v2 \
    && test -f /app/.onnx_models/all-MiniLM-L6-v2/onnx/model.onnx \
    && test -f /app/.onnx_models/all-MiniLM-L6-v2/onnx/tokenizer.json \
    && chown -R ragentric:ragentric /app
COPY --chown=ragentric:ragentric . /app

USER ragentric
EXPOSE 8000

HEALTHCHECK --interval=30s --timeout=5s --start-period=20s --retries=3 \
  CMD sh -c 'curl -fsS http://127.0.0.1:${PORT:-8000}/api/health || exit 1'

# Run with 2+ workers alongside dedicated worker container (set CATALOG_IN_PROCESS_SCHEDULER=false)
CMD ["sh", "-c", "exec uvicorn app.main:app --host 0.0.0.0 --port ${PORT:-8000} --workers ${UVICORN_WORKERS:-2} --proxy-headers --forwarded-allow-ips=*"]
