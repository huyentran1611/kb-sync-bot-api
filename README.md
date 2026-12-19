# optibot-api

NestJS + TypeScript API: scraper, Markdown conversion, OpenAI Vector Store sync (Python upload script), chat, sync history and dashboard stats. Base URL: `/api/v1`.

## Setup
1. `cp .env.example .env` and fill in `API_KEY` (your OpenAI key) and the DB password. On Windows also set `PYTHON_BIN=python`. The first upload creates a vector store, logs its id and saves it in `VECTOR_STORE_STATE_FILE`; later runs reuse it.
2. `npm install` (ESLint + Git hooks are already configured).
3. `docker compose up -d postgres`, then `npm run start:dev`.

## One-shot sync
`docker compose run --rm backend npm run sync` (exits 0 on success).

## Layout
- `src/modules/` scraper, articles, markdown, vector-store, chat, sync, dashboard
- `scripts/upload_to_vector_store.py` Vector Store upload
- `storage/articles/` generated `.md` files
