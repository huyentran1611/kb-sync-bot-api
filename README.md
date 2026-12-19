# optibot-api

Mini OptiBot: scrapes the OptiSigns support articles, converts them to Markdown, uploads them to a vector store (OpenAI Vector Store or Gemini File Search, picked from the key) and answers questions with file search. NestJS + TypeScript, PostgreSQL, a Python upload script. API base: `/api/v1`.

## Setup
1. `cp .env.example .env`, then set `API_KEY` (an OpenAI `sk-...` or Gemini `AIza...` key), `CHAT_MODEL` (a model of the same provider) `ADMIN_API_TOKEN` (16+ characters) and the DB password. Every value comes from `.env`; a missing one stops the app with its name.
2. `npm install`, `docker compose up -d postgres`, then `npm run start:dev`. The schema comes from migrations (`DATABASE_MIGRATIONS_RUN=true` applies them at startup; `npm run migration:run` / `migration:revert` by hand).

## Run the sync once
`docker compose run --rm backend npm run sync` scrapes (50 articles with the example `.env`), uploads only what changed and exits `0` on success (`1` on failure). `npm run sync -- --dry-run` uploads nothing. Each run logs `added / updated / skipped`.
- Run 1: `added=N, updated=0, skipped=0`. Run 2 right after: `added=0, updated=0, skipped=N` and nothing is uploaded.
- Daily: no scheduler inside the container (`SCRAPER_CRON_ENABLED=false`). The platform cron runs the command above once a day.
- Latest daily job log: **TODO add public link**

## Admin API and chat
`/sync/*` and `/dashboard/*` need `Authorization: Bearer <ADMIN_API_TOKEN>`; articles and chat are public. Chat is limited per client (`CHAT_RATE_LIMIT_MAX` per `CHAT_RATE_LIMIT_WINDOW_MS`, then `429`).
`POST /api/v1/chat/messages {"message": "How do I add a YouTube video?"}` answers from the uploaded docs and cites up to 3 `Article URL:` lines.

## How files are chunked and updated
Files are not split by hand: the provider chunks them while indexing. OpenAI: default strategy, 800-token chunks with 400 overlap. Gemini: set by the upload script, 400-token chunks with 40 overlap. The script logs per file: file id, bytes and an estimated chunk count (the APIs do not return the real count). A file counts as changed when the SHA-256 of its Markdown differs; the old version is deleted after the new one is live.

## What I cut
- A literal `docker run -e API_KEY=... image` cannot work: the app keeps articles and sync history in PostgreSQL, so it needs a database (compose provides one).
- Chunking by heading: files are uploaded whole and the provider chunks them. Articles deleted from the support site are only removed on a full crawl (`SYNC_REMOVE_DELETED=true` needs `SCRAPER_MAX_ARTICLES=0`).
- The real chunk count and the OpenAI and Gemini calls were only tested with fake clients, never against the real APIs.
