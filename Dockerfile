FROM python:3.12-slim

ENV PYTHONDONTWRITEBYTECODE=1 \
    PYTHONUNBUFFERED=1

WORKDIR /app

# Non-root user for hardened runtime
RUN useradd --create-home --shell /bin/bash appuser

COPY requirements.txt .
RUN pip install --no-cache-dir -r requirements.txt

COPY app.py scenario.py index.html ./
COPY backend/ ./backend/
COPY evals/ ./evals/
COPY scenarios/ ./scenarios/
COPY static/ ./static/

RUN chown -R appuser:appuser /app
USER appuser

EXPOSE 8100

# Single Uvicorn process per ARCHITECTURE.md (server-owned patrol clock)
CMD ["uvicorn", "app:app", "--host", "0.0.0.0", "--port", "8100"]
