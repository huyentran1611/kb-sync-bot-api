# OptiBot mini-clone: daily support-docs sync

`main.py` re-scrapes the Zendesk Help Center, converts articles to clean Markdown, and uploads **only new or changed** articles to a vector store (Gemini File Search or OpenAI Vector Store, picked from the key prefix). It runs once and exits (`0` = ok, `1` = failure).

## Setup and run

```bash
cp .env.sample .env          # set API_KEY (OpenAI "sk-..." or Gemini "AIza..."/"AQ....")
pip install -r requirements.txt
python main.py               # or: python main.py --dry-run   (scrape only, no API calls)
```

Docker (only `API_KEY` is required; everything else has a default, see `.env.sample`):

```bash
docker build -t optibot-job .
docker run --rm -e API_KEY=... optibot-job
```

Tests: `python -m unittest test_main` and `python -m unittest discover -s scripts/tests`.

## How it works

1. **Scrape**: `GET /api/v2/help_center/en-us/articles.json` (paged, retry with backoff on 429/5xx). Drafts and empty bodies are skipped. Default 50 articles per run; `SCRAPER_MAX_ARTICLES=0` crawls everything.
2. **Markdown**: nav, header, footer, forms, ads and images are removed; headings, lists, tables and code blocks stay; relative links become absolute. Each file is `<slug>.md` and starts with `Article URL: <url>`, which the bot cites. See [storage/articles/](storage/articles/).
3. **Delta**: every uploaded file carries `article_id`, `hash` (SHA-256 of the Markdown) and `url` as attributes. A run lists the store, compares hashes and logs `added / updated / skipped`. An updated article is uploaded first and its old version deleted after. The vector store itself is the state (found by name, `VECTOR_STORE_NAME`), so a fresh container each day needs no volume.
4. **Chunking**: static chunks of 400 tokens with 40 overlap for both Gemini and OpenAI (`VECTOR_CHUNK_TOKENS`, `VECTOR_CHUNK_OVERLAP_TOKENS`). Articles are short and self-contained, so small chunks keep each answer tied to one section. The APIs do not return chunk counts, so the log prints an estimate from file size (about 4 bytes per token).

Example last line of a run: `Job finished: total=50 added=50 updated=0 skipped=0 removed=0 failed=0 files_embedded=50 chunks_embedded=... `. The next run reports `skipped=50`.

## Assistant

Gemini File Search store `optibot-docs` (filled by the job) + the brief's system prompt, verbatim in [src/modules/chat/prompts.ts](src/modules/chat/prompts.ts). Answer to "How do I add a YouTube video?" in the chat UI of this project, with the cited `Article URL:`:

![Sample answer with cited article URL](assets/chat-youtube.png)

More screenshots: [dashboard](assets/dashboard.png), [articles](assets/articles.png).

## Daily job and logs

[`.github/workflows/daily-sync.yml`](.github/workflows/daily-sync.yml) builds the Dockerfile and runs the container every day at 03:00 UTC (also on demand). Add the repository secret `API_KEY`. Logs and the `sync-log` artifact of every run: **<repo URL>/actions/workflows/daily-sync.yml**.

## What I cut

- Images are dropped from the Markdown, not described.
- No retry of a single failed upload within the same run: the next day's run picks it up (it counts as `added`/`updated` again).
- Deleted articles are only removed with `SYNC_REMOVE_DELETED=true` and a full crawl.

## Extras (separate from the job)

`src/` is a NestJS API with PostgreSQL, chat endpoint and sync dashboard backend (`docker build --target api`, `docker-compose.yml`); `optibot-mcp` and `admin-dashboard` are sibling repos.
