# ---- build ----
FROM node:22-alpine AS build
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci
COPY . .
RUN npm run build

# ---- runtime (Node + Python for the upload script) ----
FROM node:22-alpine
WORKDIR /app
ENV NODE_ENV=production
RUN apk add --no-cache python3 py3-pip
COPY package.json package-lock.json ./
RUN npm ci --omit=dev
COPY scripts/requirements.txt scripts/requirements.txt
RUN pip install --no-cache-dir --break-system-packages -r scripts/requirements.txt
COPY --from=build /app/dist ./dist
COPY scripts ./scripts
RUN mkdir -p storage/articles
CMD ["node", "dist/main.js"]
