FROM node:22-bookworm-slim AS frontend-build
WORKDIR /app
COPY package.json package-lock.json vite.config.js ./
RUN npm ci --no-audit --no-fund
COPY frontend ./frontend
RUN npm run build

FROM python:3.12-slim-trixie AS runtime
ENV PYTHONDONTWRITEBYTECODE=1 \
    PYTHONUNBUFFERED=1 \
    HELIOS_DATA_DIR=/var/lib/helios \
    PORT=8000
WORKDIR /app

RUN apt-get update \
    && apt-get install -y --no-install-recommends blender ca-certificates gosu \
    && rm -rf /var/lib/apt/lists/* \
    && groupadd --gid 10001 helios \
    && useradd --uid 10001 --gid 10001 --no-create-home helios \
    && install -d -o helios -g helios /var/lib/helios

COPY requirements.txt ./
RUN pip install --no-cache-dir -r requirements.txt

COPY backend ./backend
COPY frontend/public/assets ./frontend/public/assets
COPY scripts/blender-rooftop.py ./scripts/blender-rooftop.py
COPY scripts/start-container.sh ./scripts/start-container.sh
COPY --from=frontend-build /app/frontend/dist ./frontend/dist

EXPOSE 8000
ENTRYPOINT ["/bin/sh", "/app/scripts/start-container.sh"]
CMD ["sh", "-c", "exec python -m uvicorn backend.main:app --host 0.0.0.0 --port \"$PORT\" --workers 1"]
