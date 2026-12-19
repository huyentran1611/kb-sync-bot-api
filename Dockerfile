# ---- build ----
FROM node:20-alpine AS build
WORKDIR /app
COPY package.json ./
RUN npm install
COPY . .
RUN npm run build

# ---- runtime (Node + Python for the upload script) ----
FROM node:20-alpine
WORKDIR /app
ENV NODE_ENV=production
RUN apk add --no-cache python3 py3-pip
COPY package.json ./
RUN npm install --omit=dev
COPY scripts/requirements.txt scripts/requirements.txt
RUN pip install --no-cache-dir --break-system-packages -r scripts/requirements.txt
COPY --from=build /app/dist ./dist
COPY scripts ./scripts
RUN mkdir -p storage/articles
EXPOSE 3000
CMD ["node", "dist/main.js"]
