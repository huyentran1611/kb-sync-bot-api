# Two targets in one file. The last stage is the default, so `docker build .` builds the daily job.
#   docker build -t optibot-job .                    -> job (python main.py, runs once and exits)
#   docker build --target api -t optibot-api .       -> NestJS API (extra, used by docker-compose.yml)

# ---- api: build ----
FROM node:22-alpine AS api-build
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci
COPY . .
RUN npm run build

# ---- api: runtime (Node + Python for the upload script) ----
FROM node:22-alpine AS api
WORKDIR /app
ENV NODE_ENV=production
RUN apk add --no-cache python3 py3-pip
COPY package.json package-lock.json ./
RUN npm ci --omit=dev
COPY requirements.txt ./
RUN pip install --no-cache-dir --break-system-packages -r requirements.txt
COPY --from=api-build /app/dist ./dist
COPY scripts ./scripts
RUN mkdir -p storage/articles
CMD ["node", "dist/main.js"]

# ---- job (default) ----
FROM python:3.13-slim AS job
WORKDIR /app
ENV PYTHONDONTWRITEBYTECODE=1 \
    PYTHONUNBUFFERED=1
COPY requirements.txt ./
RUN pip install --no-cache-dir -r requirements.txt
COPY main.py ./
COPY scripts/upload_to_vector_store.py ./scripts/upload_to_vector_store.py
# runs once and exits: 0 = ok, 1 = failure
CMD ["python", "main.py"]
