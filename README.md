# optibot-api

NestJS + TypeScript API: scraper, Markdown conversion, OpenAI Vector Store sync (Python upload script), chat, sync history and dashboard stats. Base URL: `/api/v1`.

## Setup
1. `cp .env.sample .env` and fill in `OPENAI_API_KEY`, `OPENAI_VECTOR_STORE_ID`, DB password.
2. `npm install` (tooling is already configured: ESLint + Git hooks).
3. Add NestJS and `src/modules/*`.
4. `docker compose up -d postgres` then `npm run start:dev`.

## One-shot sync
`docker compose run --rm backend npm run sync` (exits 0 on success).

## Layout
- `src/modules/` scraper, articles, markdown, vector-store, chat, sync, dashboard
- `scripts/upload_to_vector_store.py` Vector Store upload
- `storage/articles/` generated `.md` files
