"""Upload Markdown articles to a vector store: OpenAI Vector Store or Gemini File Search store.

The provider is picked from API_KEY: "sk-..." is OpenAI, "AIza..." and "AQ...." are Gemini.

Called by the NestJS sync module, but usable standalone.

Input (JSON on stdin, or --manifest FILE):
    {
      "vectorStoreId": "vs_...",              # optional: when missing, a new store is created
                                              # (Gemini: "fileSearchStores/...")
      "files": [
        {"path": "/abs/add-youtube-video.md",   # file to upload
         "name": "add-youtube-video.md",        # filename stored at the provider (shown in citations)
         "replaceFileId": "file-abc",           # optional: previous version to delete after success
         "attributes": {"url": "...", "title": "..."}}   # optional file attributes
      ],
      "deleteFileIds": ["file-old"]           # optional: files to remove from the store (articles that no longer exist)
    }

Output (JSON on stdout, one object; logs go to stderr):
    {"vectorStoreId": "...", "vectorStoreCreated": true|false,
     "results": [{"path", "name", "status": "uploaded"|"failed", "fileId", "usageBytes",
                  "estimatedChunks", "error"}],
     "uploaded": N, "failed": N,
     "removed": [{"fileId", "status": "removed"|"failed", "error"}]}   # only for deleteFileIds

Exit code is 0 when the script ran (inspect `failed`), 2 on invalid input / missing config.
API_KEY (an OpenAI or a Gemini key) must be set in the environment.

When no "vectorStoreId" is given, the script creates a vector store first, logs its id and returns it
in the output so the caller can keep using it on later runs.

Chunking (both providers): static chunks of VECTOR_CHUNK_TOKENS (default 400) with VECTOR_CHUNK_OVERLAP_TOKENS
(default 40) overlap. Neither API returns the number of chunks, so `estimatedChunks` is derived from the file size
and that strategy, assuming ~4 bytes per token. VECTOR_POLL_SECONDS / VECTOR_MAX_WAIT_SECONDS control how long a
Gemini upload is awaited.
"""
from __future__ import annotations

import argparse
import json
import logging
import math
import os
import sys
import time
from typing import Any

log = logging.getLogger("upload_to_vector_store")

BYTES_PER_TOKEN = 4  # unit conversion used only for the chunk-count estimate


def _env_int(name: str, default: int) -> int:
    """Positive integer from the environment (see .env.sample); `default` applies when the variable is not set."""
    raw = os.environ.get(name, "").strip()
    if not raw:
        return default
    try:
        value = int(raw)
    except ValueError:
        raise ValueError(f"{name} must be an integer, got {raw!r}") from None
    if value < 0:
        raise ValueError(f"{name} must not be negative")
    return value


def chunk_settings() -> tuple[int, int]:
    """(max tokens per chunk, overlap tokens): VECTOR_CHUNK_TOKENS / VECTOR_CHUNK_OVERLAP_TOKENS, used for both providers."""
    size = _env_int("VECTOR_CHUNK_TOKENS", 400)
    overlap = _env_int("VECTOR_CHUNK_OVERLAP_TOKENS", 40)
    if size < 1 or overlap * 2 > size:
        raise ValueError("VECTOR_CHUNK_TOKENS must be at least 1 and VECTOR_CHUNK_OVERLAP_TOKENS at most half of it")
    return size, overlap


def detect_provider(api_key: str) -> str:
    """"openai" for sk-... keys, "gemini" for AIza... and AQ.... keys."""
    key = api_key.strip()
    if key.startswith("sk-"):
        return "openai"
    if key.startswith(("AIza", "AQ.")):
        return "gemini"
    raise ValueError(
        'API_KEY is not a recognised key: expected an OpenAI key ("sk-...") or a Gemini key ("AIza..." or "AQ....")'
    )


def estimate_chunks(size_bytes: int, chunk_tokens: int | None = None, overlap_tokens: int | None = None) -> int:
    """Estimate how many chunks a file of `size_bytes` is split into (default: the configured strategy)."""
    if chunk_tokens is None or overlap_tokens is None:
        chunk_tokens, overlap_tokens = chunk_settings()
    tokens = max(1, math.ceil(size_bytes / BYTES_PER_TOKEN))
    if tokens <= chunk_tokens:
        return 1
    stride = chunk_tokens - overlap_tokens
    return 1 + math.ceil((tokens - chunk_tokens) / stride)


class OpenAIStore:
    """OpenAI Vector Store."""

    def __init__(self, client: Any):
        self.client = client

    def create_store(self, name: str | None = None) -> str:
        return (self.client.vector_stores.create(name=name) if name else self.client.vector_stores.create()).id

    def find_store(self, name: str) -> str | None:
        """Id of the vector store called `name`, or None."""
        for vs in self.client.vector_stores.list():
            if vs.name == name:
                return vs.id
        return None

    def list_documents(self, store_id: str) -> list[dict[str, Any]]:
        """Every file in the store as {"fileId", "attributes"}: lets a job rebuild its state from the store itself."""
        return [
            {"fileId": f.id, "attributes": dict(f.attributes or {})}
            for f in self.client.vector_stores.files.list(vector_store_id=store_id)
        ]

    def upload(self, store_id: str, path: str, name: str, attributes: dict | None) -> tuple[str, int, int]:
        """Upload one file and wait until it is indexed. Returns (file id, bytes used, estimated chunks)."""
        size, overlap = chunk_settings()
        kwargs: dict[str, Any] = {
            "chunking_strategy": {"type": "static", "static": {"max_chunk_size_tokens": size, "chunk_overlap_tokens": overlap}}
        }
        if attributes:
            kwargs["attributes"] = attributes
        with open(path, "rb") as fh:
            vs_file = self.client.vector_stores.files.upload_and_poll(
                vector_store_id=store_id, file=(name, fh), **kwargs
            )
        if getattr(vs_file, "status", None) != "completed":
            last_error = getattr(vs_file, "last_error", None)
            message = getattr(last_error, "message", None) or f"status={vs_file.status}"
            raise RuntimeError(f"vector store ingestion did not complete: {message}")
        used = vs_file.usage_bytes
        return vs_file.id, used, estimate_chunks(used or os.path.getsize(path), size, overlap)

    def remove(self, store_id: str, file_id: str) -> None:
        """Take a file out of the vector store (raises on failure), then delete the file itself (best effort)."""
        self.client.vector_stores.files.delete(file_id, vector_store_id=store_id)
        try:
            self.client.files.delete(file_id)
        except Exception as exc:  # noqa: BLE001
            log.warning("removed %s from the vector store but could not delete the file: %s", file_id, exc)

    def delete_previous(self, store_id: str, file_id: str) -> None:
        """Remove the superseded version. Failure is only a warning: the new file is already live."""
        try:
            self.client.vector_stores.files.delete(file_id, vector_store_id=store_id)
        except Exception as exc:  # noqa: BLE001
            log.warning("could not detach old file %s: %s", file_id, exc)
        try:
            self.client.files.delete(file_id)
        except Exception as exc:  # noqa: BLE001
            log.warning("could not delete old file %s: %s", file_id, exc)
        else:
            log.info("replaced old file %s", file_id)


class GeminiStore:
    """Gemini File Search store. A file's id is the name of its document, e.g. fileSearchStores/x/documents/y."""

    def __init__(self, client: Any, sleep: Any = time.sleep):
        self.client = client
        self.sleep = sleep

    def create_store(self, name: str | None = None) -> str:
        config = {"display_name": name} if name else None
        return self.client.file_search_stores.create(config=config).name

    def find_store(self, name: str) -> str | None:
        """Name of the file search store called `name`, or None."""
        for fs in self.client.file_search_stores.list():
            if fs.display_name == name:
                return fs.name
        return None

    def list_documents(self, store_id: str) -> list[dict[str, Any]]:
        """Every document in the store as {"fileId", "attributes"}: lets a job rebuild its state from the store itself."""
        documents = []
        for doc in self.client.file_search_stores.documents.list(parent=store_id):
            attributes = {
                m.key: m.string_value if m.string_value is not None else m.numeric_value
                for m in (doc.custom_metadata or [])
            }
            documents.append({"fileId": doc.name, "attributes": attributes})
        return documents

    def upload(self, store_id: str, path: str, name: str, attributes: dict | None) -> tuple[str, int, int]:
        size, overlap = chunk_settings()
        config: dict[str, Any] = {
            "display_name": name,
            "chunking_config": {
                "white_space_config": {
                    "max_tokens_per_chunk": size,
                    "max_overlap_tokens": overlap,
                }
            },
        }
        if attributes:
            config["custom_metadata"] = [{"key": k, "string_value": str(v)} for k, v in attributes.items()]
        operation = self.client.file_search_stores.upload_to_file_search_store(
            file=path, file_search_store_name=store_id, config=config
        )
        poll = _env_int("VECTOR_POLL_SECONDS", 2) or 1
        max_wait = _env_int("VECTOR_MAX_WAIT_SECONDS", 600)
        waited = 0
        while not operation.done:
            if waited >= max_wait:
                raise RuntimeError(f"indexing did not finish within {max_wait}s")
            self.sleep(poll)
            waited += poll
            operation = self.client.operations.get(operation)
        if operation.error:
            raise RuntimeError(f"file search ingestion failed: {operation.error}")
        file_size = os.path.getsize(path)
        return operation.response.document_name, file_size, estimate_chunks(file_size, size, overlap)

    def remove(self, store_id: str, file_id: str) -> None:
        """Delete the document from the file search store (raises on failure)."""
        self.client.file_search_stores.documents.delete(name=file_id, config={"force": True})

    def delete_previous(self, store_id: str, file_id: str) -> None:
        """Remove the superseded version. Failure is only a warning: the new document is already live."""
        try:
            self.client.file_search_stores.documents.delete(name=file_id, config={"force": True})
        except Exception as exc:  # noqa: BLE001
            log.warning("could not delete old document %s: %s", file_id, exc)
        else:
            log.info("replaced old document %s", file_id)


def make_store(api_key: str) -> Any:
    """The store adapter for the provider this key belongs to (SDKs are imported lazily so tests run without them)."""
    if detect_provider(api_key) == "openai":
        from openai import OpenAI

        return OpenAIStore(OpenAI(api_key=api_key))
    from google import genai

    return GeminiStore(genai.Client(api_key=api_key))


def upload_one(store: Any, store_id: str, entry: dict) -> dict:
    path = entry["path"]
    name = entry.get("name") or os.path.basename(path)
    result: dict[str, Any] = {
        "path": path,
        "name": name,
        "status": "failed",
        "fileId": None,
        "usageBytes": None,
        "estimatedChunks": None,
        "error": None,
    }
    try:
        file_id, used, chunks = store.upload(store_id, path, name, entry.get("attributes"))
        result.update(status="uploaded", fileId=file_id, usageBytes=used, estimatedChunks=chunks)
        log.info("uploaded %s -> %s (usage_bytes=%s, ~%s chunks)", name, file_id, used, chunks)
    except Exception as exc:  # noqa: BLE001 - report per-file, keep going
        result["error"] = f"{type(exc).__name__}: {exc}"
        log.error("failed %s: %s", name, result["error"])
        return result

    old_id = entry.get("replaceFileId")
    if old_id and old_id != result["fileId"]:
        store.delete_previous(store_id, old_id)
    return result


def ensure_vector_store(store: Any, vector_store_id: str | None, name: str | None = None) -> tuple[str, bool]:
    """Return (id, created). Without an id, reuse the store called `name` if one exists, else create it."""
    if vector_store_id:
        return vector_store_id, False
    if name:
        existing = store.find_store(name)
        if existing:
            log.info("found vector store %s (%s)", existing, name)
            return existing, False
    store_id = store.create_store(name)
    log.info("created vector store %s", store_id)
    return store_id, True


def remove_files(store: Any, store_id: str, file_ids: list) -> list:
    """Remove each file; one failure is reported and does not stop the others."""
    results = []
    for file_id in file_ids:
        try:
            store.remove(store_id, file_id)
            results.append({"fileId": file_id, "status": "removed", "error": None})
            log.info("removed %s", file_id)
        except Exception as exc:  # noqa: BLE001
            results.append({"fileId": file_id, "status": "failed", "error": f"{type(exc).__name__}: {exc}"})
            log.error("could not remove %s: %s", file_id, exc)
    return results


def run(store: Any, payload: dict) -> dict:
    files = payload.get("files")
    if not isinstance(files, list):
        raise ValueError("payload needs a 'files' list")
    delete_ids = payload.get("deleteFileIds") or []
    if not isinstance(delete_ids, list):
        raise ValueError("'deleteFileIds' must be a list")
    vector_store_id, created = ensure_vector_store(store, payload.get("vectorStoreId"))
    results = [upload_one(store, vector_store_id, f) for f in files]
    failed = sum(1 for r in results if r["status"] != "uploaded")
    output = {
        "vectorStoreId": vector_store_id,
        "vectorStoreCreated": created,
        "results": results,
        "uploaded": len(results) - failed,
        "failed": failed,
    }
    if delete_ids:
        output["removed"] = remove_files(store, vector_store_id, delete_ids)
    return output


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("--manifest", help="JSON manifest file (default: read stdin)")
    args = parser.parse_args(argv)

    logging.basicConfig(level=logging.INFO, stream=sys.stderr, format="%(levelname)s %(message)s")

    try:
        raw = open(args.manifest, encoding="utf-8").read() if args.manifest else sys.stdin.read()
        payload = json.loads(raw)
    except (OSError, json.JSONDecodeError) as exc:
        log.error("cannot read input: %s", exc)
        return 2

    api_key = os.environ.get("API_KEY")
    if not api_key:
        log.error("API_KEY is not set")
        return 2

    try:
        output = run(make_store(api_key), payload)
    except ValueError as exc:
        log.error("%s", exc)
        return 2

    sys.stdout.write(json.dumps(output))
    sys.stdout.flush()
    return 0


if __name__ == "__main__":
    sys.exit(main())
