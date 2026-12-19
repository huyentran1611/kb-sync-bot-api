"""Daily job: re-scrape the OptiSigns Help Center, upload only new/changed articles to a vector store.

    docker run -e API_KEY=... <image>        # runs once, prints the counts and exits (0 = ok, 1 = failure)

Steps: fetch articles (Zendesk API) -> clean Markdown -> compare each article's SHA-256 with the hash stored
as an attribute of its file in the vector store -> upload only the delta (added / updated) -> log the counts.
The vector store is the only state (found by name), so the job works on a fresh container every day.
"""
from __future__ import annotations

import argparse
import hashlib
import json
import logging
import os
import re
import sys
import time
import unicodedata
from collections import Counter
from pathlib import Path
from typing import Any
from urllib.error import HTTPError, URLError
from urllib.parse import quote, urlencode, urljoin, urlparse
from urllib.request import Request, urlopen

from bs4 import BeautifulSoup
from dotenv import load_dotenv
from markdownify import markdownify

REPO_ROOT = Path(__file__).resolve().parent
sys.path.insert(0, str(REPO_ROOT))

from scripts.upload_to_vector_store import (  # noqa: E402
    detect_provider,
    ensure_vector_store,
    make_store,
    remove_files,
    upload_one,
)

log = logging.getLogger("optibot_job")
REMOVE_SELECTORS = (
    "script, style, noscript, iframe, object, embed, form, button, input, select, "
    "textarea, svg, canvas, nav, header, footer, aside, [aria-hidden='true'], "
    ".article-votes, .article-vote, .article-comments, .article-attachments, "
    ".article-relatives, .share, .social-share, .sidebar, .breadcrumbs, "
    ".advert, .ad, .ads, img, picture, video, audio, source"
)


# --------------------------------------------------------------------------- Markdown


def build_document(title: str, url: str, html: str) -> str:
    """Article HTML -> Markdown: no nav/ads/images, absolute links, headings and code blocks kept."""
    soup = BeautifulSoup(html or "", "html.parser")
    for element in soup.select(REMOVE_SELECTORS):
        element.decompose()

    for link in soup.find_all("a"):
        href = (link.get("href") or "").strip()
        if not href or href.startswith("#") or href.lower().startswith("javascript:"):
            link.unwrap()
        else:
            link["href"] = urljoin(url, href)

    body = markdownify(str(soup), heading_style="ATX", bullets="-").strip()
    body = re.sub(r"[ \t]+$", "", body, flags=re.MULTILINE)
    body = re.sub(r"\n{3,}", "\n\n", body)
    return f"# {title.strip()}\n\nArticle URL: {url}\n\n{body}\n"


def article_hash(document: str) -> str:
    return hashlib.sha256(document.encode("utf-8")).hexdigest()


def article_slug(title: str) -> str:
    normalized = unicodedata.normalize("NFKD", title).encode("ascii", "ignore").decode("ascii")
    slug = re.sub(r"[^a-z0-9]+", "-", normalized.lower()).strip("-")
    return slug or "article"


def assign_filenames(articles: list[dict[str, str]]) -> dict[str, str]:
    """article id -> "<slug>.md"; titles that share a slug get "<slug>-<id>.md" so names are stable between runs."""
    slugs = {a["id"]: article_slug(a["title"]) for a in articles}
    counts = Counter(slugs.values())
    return {i: f"{s}-{i}.md" if counts[s] > 1 else f"{s}.md" for i, s in slugs.items()}


def article_action(remote: dict[str, Any] | None, content_hash: str) -> str:
    """added: not in the store yet. skipped: same hash. updated: hash changed."""
    if not remote:
        return "added"
    return "skipped" if remote["attributes"].get("hash") == content_hash else "updated"


# --------------------------------------------------------------------------- scrape


def _retry_delay(retry_after: str | None, retry_base_ms: int, attempt: int) -> float:
    if retry_after:
        try:
            seconds = float(retry_after)
            if seconds > 0:
                return seconds
        except ValueError:
            pass
    return retry_base_ms * (2 ** (attempt - 1)) / 1000


def fetch_page(config: dict[str, Any], page: int, per_page: int) -> dict[str, Any]:
    query = urlencode({"page": page, "per_page": per_page, "sort_by": "updated_at", "sort_order": "desc"})
    url = f"{config['base_url']}/api/v2/help_center/{quote(config['locale'])}/articles.json?{query}"
    request = Request(url, headers={"Accept": "application/json", "User-Agent": config["user_agent"]})

    for attempt in range(1, config["max_attempts"] + 1):
        last = attempt == config["max_attempts"]
        try:
            with urlopen(request, timeout=config["timeout_ms"] / 1000) as response:
                data = json.loads(response.read().decode("utf-8"))
        except HTTPError as exc:
            if last or not (exc.code == 429 or exc.code >= 500):
                raise RuntimeError(f"Failed to fetch articles page {page}: HTTP {exc.code}") from exc
            delay = _retry_delay(exc.headers.get("Retry-After"), config["retry_base_ms"], attempt)
            log.warning("Page %s failed (HTTP %s); retrying in %.1fs", page, exc.code, delay)
            time.sleep(delay)
            continue
        except (URLError, TimeoutError) as exc:
            if last:
                raise RuntimeError(f"Failed to fetch articles page {page}: {exc}") from exc
            delay = _retry_delay(None, config["retry_base_ms"], attempt)
            log.warning("Page %s request failed; retrying in %.1fs", page, delay)
            time.sleep(delay)
            continue

        if not isinstance(data, dict) or not isinstance(data.get("articles"), list):
            raise RuntimeError(f"Unexpected response for articles page {page}: missing articles list")
        return data

    raise RuntimeError(f"Failed to fetch articles page {page}")


def fetch_articles(config: dict[str, Any]) -> list[dict[str, str]]:
    limit = config["limit"]
    articles: list[dict[str, str]] = []
    ignored = 0
    page = 1

    while True:
        remaining = limit - len(articles) if limit else config["page_size"]
        if remaining <= 0:
            break
        data = fetch_page(config, page, min(config["page_size"], remaining))
        for item in data["articles"]:
            title = (item.get("title") or item.get("name") or "").strip()
            body = item.get("body") or ""
            if item.get("draft") or not title or not body.strip():
                ignored += 1
                continue
            articles.append({"id": str(item["id"]), "title": title, "url": item["html_url"], "html": body})
            if limit and len(articles) >= limit:
                break
        if not data.get("next_page") or not data["articles"]:
            break
        page += 1

    log.info("Scraped %s articles%s", len(articles), f" (ignored {ignored} drafts/empty)" if ignored else "")
    return articles


# --------------------------------------------------------------------------- config


def read_config(limit_override: int | None = None, require_api_key: bool = True) -> dict[str, Any]:
    """Every value can be set in the environment (see .env.sample); the defaults let `-e API_KEY=...` be enough."""
    load_dotenv(REPO_ROOT / ".env")
    env = os.environ.get
    api_key = env("API_KEY", "").strip()
    if require_api_key:
        if not api_key:
            raise ValueError("API_KEY is required")
        detect_provider(api_key)  # fails with a clear message for an unknown key format

    base_url = env("SCRAPER_BASE_URL", "https://support.optisigns.com").rstrip("/")
    if urlparse(base_url).scheme not in {"http", "https"} or not urlparse(base_url).netloc:
        raise ValueError("SCRAPER_BASE_URL must be an absolute HTTP(S) URL")

    config = {
        "api_key": api_key,
        "base_url": base_url,
        "locale": env("SCRAPER_LOCALE", "en-us"),
        "limit": limit_override if limit_override is not None else int(env("SCRAPER_MAX_ARTICLES", "50")),
        "page_size": int(env("SCRAPER_PAGE_SIZE", "100")),
        "max_attempts": int(env("SCRAPER_MAX_ATTEMPTS", "4")),
        "retry_base_ms": int(env("SCRAPER_RETRY_BASE_MS", "500")),
        "timeout_ms": int(env("SCRAPER_TIMEOUT_MS", "30000")),
        "user_agent": env("SCRAPER_USER_AGENT", "OptiBotJob/0.1"),
        "articles_path": Path(env("ARTICLES_STORAGE_PATH", str(REPO_ROOT / "storage" / "articles"))),
        "store_name": env("VECTOR_STORE_NAME", "optibot-docs"),
        "remove_deleted": env("SYNC_REMOVE_DELETED", "false").strip().lower() == "true",
    }
    if config["limit"] < 0:
        raise ValueError("SCRAPER_MAX_ARTICLES must be 0 or greater")
    if config["page_size"] < 1 or config["max_attempts"] < 1 or config["timeout_ms"] < 1:
        raise ValueError("SCRAPER_PAGE_SIZE, SCRAPER_MAX_ATTEMPTS and SCRAPER_TIMEOUT_MS must be positive")
    if config["remove_deleted"] and config["limit"] != 0:
        raise ValueError("SYNC_REMOVE_DELETED=true requires SCRAPER_MAX_ARTICLES=0 for a full crawl")
    return config


# --------------------------------------------------------------------------- job


def prepare_articles(scraped: list[dict[str, str]], articles_path: Path) -> list[dict[str, Any]]:
    """Write each article as <slug>.md and compute its content hash."""
    articles_path.mkdir(parents=True, exist_ok=True)
    filenames = assign_filenames(scraped)
    prepared = []
    for article in scraped:
        document = build_document(article["title"], article["url"], article["html"])
        path = articles_path / filenames[article["id"]]
        path.write_text(document, encoding="utf-8")
        prepared.append(
            {**article, "filename": filenames[article["id"]], "path": str(path.resolve()), "hash": article_hash(document)}
        )
    return prepared


def remote_index(documents: list[dict[str, Any]]) -> dict[str, dict[str, Any]]:
    """article id -> the stored file, rebuilt from the attributes the job wrote on upload."""
    return {str(d["attributes"]["article_id"]): d for d in documents if d["attributes"].get("article_id")}


def format_summary(summary: dict[str, int]) -> str:
    return (
        f"total={summary['total']} added={summary['added']} updated={summary['updated']} "
        f"skipped={summary['skipped']} removed={summary['removed']} failed={summary['failed']} "
        f"files_embedded={summary['files_embedded']} chunks_embedded={summary['chunks_embedded']}"
    )


def run_job(dry_run: bool = False, limit_override: int | None = None) -> dict[str, int]:
    config = read_config(limit_override, require_api_key=not dry_run)
    scraped = fetch_articles(config)
    if not scraped:
        raise RuntimeError("The crawl returned no valid articles; nothing was uploaded")
    prepared = prepare_articles(scraped, config["articles_path"])

    summary = {k: 0 for k in ("added", "updated", "skipped", "removed", "failed", "files_embedded", "chunks_embedded")}
    summary["total"] = len(prepared)

    if dry_run:
        summary["added"] = len(prepared)
        log.info("Dry run (no API calls, every article counts as added): %s", format_summary(summary))
        return summary

    store = make_store(config["api_key"])
    store_id, created = ensure_vector_store(store, None, config["store_name"])
    remote = {} if created else remote_index(store.list_documents(store_id))
    log.info("Vector store %s holds %s files from earlier runs", store_id, len(remote))

    for item in prepared:
        previous = remote.get(item["id"])
        action = article_action(previous, item["hash"])
        if action == "skipped":
            summary["skipped"] += 1
            continue
        result = upload_one(
            store,
            store_id,
            {
                "path": item["path"],
                "name": item["filename"],
                "replaceFileId": previous["fileId"] if previous else None,
                "attributes": {"article_id": item["id"], "hash": item["hash"], "url": item["url"], "title": item["title"][:500]},
            },
        )
        if result["status"] != "uploaded":
            summary["failed"] += 1
            log.error("Upload failed for %s: %s", item["url"], result["error"])
            continue
        summary[action] += 1
        summary["files_embedded"] += 1
        summary["chunks_embedded"] += result["estimatedChunks"] or 0
        log.info("%s %s (~%s chunks)", action.capitalize(), item["filename"], result["estimatedChunks"])

    if config["remove_deleted"]:
        crawled = {item["id"] for item in prepared}
        stale = [d["fileId"] for article_id, d in remote.items() if article_id not in crawled]
        for outcome in remove_files(store, store_id, stale):
            summary["removed" if outcome["status"] == "removed" else "failed"] += 1

    log.info("Job finished: %s (chunk counts are estimates, see README)", format_summary(summary))
    return summary


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description="Scrape support articles and sync the changes to a vector store.")
    parser.add_argument("--dry-run", action="store_true", help="scrape and write Markdown without calling the AI API")
    parser.add_argument("--limit", type=int, help="override SCRAPER_MAX_ARTICLES (0 means all articles)")
    args = parser.parse_args(argv)
    logging.basicConfig(level=logging.INFO, format="%(asctime)s %(levelname)s %(message)s")
    for noisy in ("httpx", "httpx2", "httpcore", "google_genai", "openai"):
        logging.getLogger(noisy).setLevel(logging.WARNING)

    try:
        summary = run_job(dry_run=args.dry_run, limit_override=args.limit)
    except (OSError, RuntimeError, ValueError, URLError) as exc:
        log.error("%s", exc)
        return 1
    return 1 if summary["failed"] else 0


if __name__ == "__main__":
    raise SystemExit(main())
