"""Upload Markdown articles to an OpenAI Vector Store (via the OpenAI API).

Called by the NestJS sync module, but usable standalone.

Input (JSON on stdin, or --manifest FILE):
    {
      "vectorStoreId": "vs_...",              # optional: when missing, a new vector store is created
      "files": [
        {"path": "/abs/add-youtube-video.md",   # file to upload
         "name": "add-youtube-video.md",        # filename stored in OpenAI (shown in citations)
         "replaceFileId": "file-abc",           # optional: previous version to delete after success
         "attributes": {"url": "...", "title": "..."}}   # optional vector-store file attributes
      ]
    }

Output (JSON on stdout, one object; logs go to stderr):
    {"vectorStoreId": "...", "vectorStoreCreated": true|false,
     "results": [{"path", "name", "status": "uploaded"|"failed", "fileId", "usageBytes",
                  "estimatedChunks", "error"}],
     "uploaded": N, "failed": N}

Exit code is 0 when the script ran (inspect `failed`), 2 on invalid input / missing config.
API_KEY (the OpenAI API key) must be set in the environment.

When no "vectorStoreId" is given, the script creates a vector store first, logs its id and returns it
in the output so the caller can keep using it on later runs.

Chunk counts: the API does not return the number of chunks, so `estimatedChunks` is derived
from the file size using the default chunking strategy (800-token chunks, 400-token overlap,
~4 bytes/token).
"""
from __future__ import annotations

import argparse
import json
import logging
import math
import os
import sys
from typing import Any

log = logging.getLogger("upload_to_vector_store")

CHUNK_TOKENS = 800
CHUNK_OVERLAP_TOKENS = 400
BYTES_PER_TOKEN = 4


def estimate_chunks(size_bytes: int) -> int:
    """Estimate how many chunks OpenAI creates for a file of `size_bytes` (default strategy)."""
    tokens = max(1, math.ceil(size_bytes / BYTES_PER_TOKEN))
    if tokens <= CHUNK_TOKENS:
        return 1
    stride = CHUNK_TOKENS - CHUNK_OVERLAP_TOKENS
    return 1 + math.ceil((tokens - CHUNK_TOKENS) / stride)


def upload_one(client: Any, vector_store_id: str, entry: dict) -> dict:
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
        kwargs: dict[str, Any] = {}
        if entry.get("attributes"):
            kwargs["attributes"] = entry["attributes"]
        with open(path, "rb") as fh:
            vs_file = client.vector_stores.files.upload_and_poll(
                vector_store_id=vector_store_id, file=(name, fh), **kwargs
            )
        if getattr(vs_file, "status", None) != "completed":
            last_error = getattr(vs_file, "last_error", None)
            message = getattr(last_error, "message", None) or f"status={vs_file.status}"
            raise RuntimeError(f"vector store ingestion did not complete: {message}")

        result.update(
            status="uploaded",
            fileId=vs_file.id,
            usageBytes=vs_file.usage_bytes,
            estimatedChunks=estimate_chunks(vs_file.usage_bytes or os.path.getsize(path)),
        )
        log.info(
            "uploaded %s -> %s (usage_bytes=%s, ~%s chunks)",
            name, vs_file.id, result["usageBytes"], result["estimatedChunks"],
        )
    except Exception as exc:  # noqa: BLE001 - report per-file, keep going
        result["error"] = f"{type(exc).__name__}: {exc}"
        log.error("failed %s: %s", name, result["error"])
        return result

    old_id = entry.get("replaceFileId")
    if old_id and old_id != result["fileId"]:
        _delete_previous(client, vector_store_id, old_id)
    return result


def _delete_previous(client: Any, vector_store_id: str, file_id: str) -> None:
    """Remove the superseded version. Failure is only a warning: the new file is already live."""
    try:
        client.vector_stores.files.delete(file_id, vector_store_id=vector_store_id)
    except Exception as exc:  # noqa: BLE001
        log.warning("could not detach old file %s: %s", file_id, exc)
    try:
        client.files.delete(file_id)
    except Exception as exc:  # noqa: BLE001
        log.warning("could not delete old file %s: %s", file_id, exc)
    else:
        log.info("replaced old file %s", file_id)


def ensure_vector_store(client: Any, vector_store_id: str | None) -> tuple[str, bool]:
    """Return (id, created). Create a vector store only when no id was given."""
    if vector_store_id:
        return vector_store_id, False
    store = client.vector_stores.create()
    log.info("created vector store %s", store.id)
    return store.id, True


def run(client: Any, payload: dict) -> dict:
    files = payload.get("files")
    if not isinstance(files, list):
        raise ValueError("payload needs a 'files' list")
    vector_store_id, created = ensure_vector_store(client, payload.get("vectorStoreId"))
    results = [upload_one(client, vector_store_id, f) for f in files]
    failed = sum(1 for r in results if r["status"] != "uploaded")
    return {
        "vectorStoreId": vector_store_id,
        "vectorStoreCreated": created,
        "results": results,
        "uploaded": len(results) - failed,
        "failed": failed,
    }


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

    from openai import OpenAI  # imported lazily so tests can run without the package

    try:
        output = run(OpenAI(api_key=api_key), payload)
    except ValueError as exc:
        log.error("%s", exc)
        return 2

    sys.stdout.write(json.dumps(output))
    sys.stdout.flush()
    return 0


if __name__ == "__main__":
    sys.exit(main())
