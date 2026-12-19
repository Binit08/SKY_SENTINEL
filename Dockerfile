FROM python:3.12-slim

ENV PYTHONDONTWRITEBYTECODE=1 \
    PYTHONUNBUFFERED=1

WORKDIR /app

# Install ffmpeg/ffprobe for video container probing & frame extraction (no PyTorch in slim image)
RUN apt-get update && \
    apt-get install -y --no-install-recommends ffmpeg && \
    rm -rf /var/lib/apt/lists/*

# Non-root user for hardened runtime
RUN useradd --create-home --shell /bin/bash appuser

COPY requirements.txt .
RUN pip install --no-cache-dir -r requirements.txt

COPY app.py scenario.py index.html ./
COPY backend/ ./backend/
COPY evals/ ./evals/
COPY scenarios/ ./scenarios/
COPY static/ ./static/

RUN mkdir -p /app/uploads && chown -R appuser:appuser /app
USER appuser

EXPOSE 8100

# Single Uvicorn process per ARCHITECTURE.md (server-owned patrol clock), honoring cloud $PORT
CMD ["sh", "-c", "uvicorn app:app --host 0.0.0.0 --port ${PORT:-8100}"]
