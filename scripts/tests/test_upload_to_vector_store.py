import os
import sys
import tempfile
import unittest
from types import SimpleNamespace
from unittest import mock

sys.path.insert(0, os.path.join(os.path.dirname(__file__), ".."))
import upload_to_vector_store as up  # noqa: E402


class FakeFiles:
    def __init__(self, behaviour):
        self.behaviour = behaviour
        self.deleted = []
        self.uploaded = []

    def upload_and_poll(self, vector_store_id, file, **kwargs):
        name = file[0]
        self.uploaded.append((vector_store_id, name, kwargs))
        outcome = self.behaviour(name)
        if isinstance(outcome, Exception):
            raise outcome
        return outcome

    def delete(self, file_id, vector_store_id=None):
        self.deleted.append(("vs", file_id, vector_store_id))


class FakeClient:
    def __init__(self, behaviour, files_delete_error=None):
        self.vs_files = FakeFiles(behaviour)
        self.created_stores = []
        self.vector_stores = SimpleNamespace(files=self.vs_files, create=self._create_store)
        self.deleted_files = []
        self._err = files_delete_error
        self.files = SimpleNamespace(delete=self._delete_file)

    def _create_store(self, **kwargs):
        self.created_stores.append(kwargs)
        return SimpleNamespace(id="vs_new")

    def _delete_file(self, file_id):
        if self._err:
            raise self._err
        self.deleted_files.append(file_id)


def run_openai(client, payload):
    return up.run(up.OpenAIStore(client), payload)


def completed(fid="file-new", size=3200):
    return SimpleNamespace(id=fid, status="completed", usage_bytes=size, last_error=None)


class EstimateChunks(unittest.TestCase):
    def test_small_file_is_one_chunk(self):
        self.assertEqual(up.estimate_chunks(100), 1)
        self.assertEqual(up.estimate_chunks(1600), 1)  # exactly 400 tokens

    def test_overlap_stride(self):
        # 1600 tokens with 400-token chunks and 40 overlap -> 1 + ceil(1200/360) = 5
        self.assertEqual(up.estimate_chunks(6400), 5)

    def test_chunk_settings_come_from_the_environment(self):
        with mock.patch.dict(os.environ, {"VECTOR_CHUNK_TOKENS": "800", "VECTOR_CHUNK_OVERLAP_TOKENS": "400"}):
            self.assertEqual(up.chunk_settings(), (800, 400))
            self.assertEqual(up.estimate_chunks(6400), 3)  # 1600 tokens -> 1 + ceil(800/400)

    def test_invalid_chunk_settings_are_rejected(self):
        for env in ({"VECTOR_CHUNK_TOKENS": "abc"}, {"VECTOR_CHUNK_TOKENS": "100", "VECTOR_CHUNK_OVERLAP_TOKENS": "80"}):
            with mock.patch.dict(os.environ, env), self.assertRaises(ValueError):
                up.chunk_settings()

    def test_zero_bytes(self):
        self.assertEqual(up.estimate_chunks(0), 1)


class RunTests(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)

    def _file(self, name, text="# T\n\nbody"):
        p = os.path.join(self.tmp.name, name)
        with open(p, "w", encoding="utf-8") as fh:
            fh.write(text)
        return p

    def test_uploads_and_reports(self):
        client = FakeClient(lambda n: completed("file-1", 6400))
        out = run_openai(client, {
            "vectorStoreId": "vs_1",
            "files": [{"path": self._file("a.md"), "name": "a.md", "attributes": {"url": "u"}}],
        })
        self.assertEqual((out["uploaded"], out["failed"]), (1, 0))
        r = out["results"][0]
        self.assertEqual((r["status"], r["fileId"], r["usageBytes"], r["estimatedChunks"]), ("uploaded", "file-1", 6400, 5))
        self.assertEqual(
            client.vs_files.uploaded[0],
            (
                "vs_1",
                "a.md",
                {
                    "chunking_strategy": {"type": "static", "static": {"max_chunk_size_tokens": 400, "chunk_overlap_tokens": 40}},
                    "attributes": {"url": "u"},
                },
            ),
        )

    def test_replaces_old_file_after_success(self):
        client = FakeClient(lambda n: completed("file-new"))
        run_openai(client, {"vectorStoreId": "vs_1",
                        "files": [{"path": self._file("a.md"), "name": "a.md", "replaceFileId": "file-old"}]})
        self.assertEqual(client.vs_files.deleted, [("vs", "file-old", "vs_1")])
        self.assertEqual(client.deleted_files, ["file-old"])

    def test_keeps_old_file_when_upload_fails(self):
        client = FakeClient(lambda n: RuntimeError("boom"))
        out = run_openai(client, {"vectorStoreId": "vs_1",
                              "files": [{"path": self._file("a.md"), "name": "a.md", "replaceFileId": "file-old"}]})
        self.assertEqual(out["failed"], 1)
        self.assertIn("boom", out["results"][0]["error"])
        self.assertEqual(client.vs_files.deleted, [])
        self.assertEqual(client.deleted_files, [])

    def test_one_failure_does_not_stop_others(self):
        def behaviour(name):
            return RuntimeError("bad") if name == "a.md" else completed("file-b")
        client = FakeClient(behaviour)
        out = run_openai(client, {"vectorStoreId": "vs_1", "files": [
            {"path": self._file("a.md"), "name": "a.md"},
            {"path": self._file("b.md"), "name": "b.md"},
        ]})
        self.assertEqual([r["status"] for r in out["results"]], ["failed", "uploaded"])
        self.assertEqual((out["uploaded"], out["failed"]), (1, 1))

    def test_non_completed_status_is_failure(self):
        bad = SimpleNamespace(id="file-x", status="failed", usage_bytes=0,
                              last_error=SimpleNamespace(message="unsupported"))
        out = run_openai(FakeClient(lambda n: bad), {"vectorStoreId": "vs_1",
                     "files": [{"path": self._file("a.md"), "name": "a.md"}]})
        self.assertEqual(out["results"][0]["status"], "failed")
        self.assertIn("unsupported", out["results"][0]["error"])

    def test_missing_local_file_is_reported(self):
        out = run_openai(FakeClient(lambda n: completed()), {"vectorStoreId": "vs_1",
                     "files": [{"path": os.path.join(self.tmp.name, "nope.md"), "name": "nope.md"}]})
        self.assertEqual(out["failed"], 1)

    def test_delete_failure_of_old_file_is_not_fatal(self):
        client = FakeClient(lambda n: completed("file-new"), files_delete_error=RuntimeError("nope"))
        out = run_openai(client, {"vectorStoreId": "vs_1",
                              "files": [{"path": self._file("a.md"), "name": "a.md", "replaceFileId": "file-old"}]})
        self.assertEqual(out["uploaded"], 1)

    def test_invalid_payload(self):
        with self.assertRaises(ValueError):
            run_openai(FakeClient(lambda n: completed()), {"vectorStoreId": "vs_1"})

    def test_uses_the_given_vector_store_without_creating_one(self):
        client = FakeClient(lambda n: completed())
        out = run_openai(client, {"vectorStoreId": "vs_1",
                              "files": [{"path": self._file("a.md"), "name": "a.md"}]})
        self.assertEqual(client.created_stores, [])
        self.assertEqual((out["vectorStoreId"], out["vectorStoreCreated"]), ("vs_1", False))

    def test_creates_a_vector_store_when_no_id_is_given(self):
        client = FakeClient(lambda n: completed())
        out = run_openai(client, {"files": [{"path": self._file("a.md"), "name": "a.md"}]})
        self.assertEqual(client.created_stores, [{}])
        self.assertEqual((out["vectorStoreId"], out["vectorStoreCreated"]), ("vs_new", True))
        self.assertEqual(client.vs_files.uploaded[0][0], "vs_new")  # files go into the new store

    def test_empty_id_counts_as_missing(self):
        client = FakeClient(lambda n: completed())
        out = run_openai(client, {"vectorStoreId": "", "files": []})
        self.assertTrue(out["vectorStoreCreated"])

    def test_creation_failure_is_not_swallowed(self):
        client = FakeClient(lambda n: completed())
        client.vector_stores.create = lambda **kw: (_ for _ in ()).throw(RuntimeError("quota"))
        with self.assertRaises(RuntimeError):
            run_openai(client, {"files": [{"path": self._file("a.md"), "name": "a.md"}]})


class RemoveTests(unittest.TestCase):
    def test_openai_removes_from_the_store_and_deletes_the_file(self):
        client = FakeClient(lambda n: completed())
        out = run_openai(client, {"vectorStoreId": "vs_1", "files": [], "deleteFileIds": ["file-a", "file-b"]})
        self.assertEqual(out["removed"], [
            {"fileId": "file-a", "status": "removed", "error": None},
            {"fileId": "file-b", "status": "removed", "error": None},
        ])
        self.assertEqual(client.vs_files.deleted, [("vs", "file-a", "vs_1"), ("vs", "file-b", "vs_1")])
        self.assertEqual(client.deleted_files, ["file-a", "file-b"])

    def test_openai_keeps_going_after_one_failure_and_reports_it(self):
        client = FakeClient(lambda n: completed())
        original = client.vs_files.delete

        def flaky(file_id, vector_store_id=None):
            if file_id == "file-a":
                raise RuntimeError("not found")
            original(file_id, vector_store_id)

        client.vs_files.delete = flaky
        out = run_openai(client, {"vectorStoreId": "vs_1", "files": [], "deleteFileIds": ["file-a", "file-b"]})
        self.assertEqual([r["status"] for r in out["removed"]], ["failed", "removed"])
        self.assertIn("not found", out["removed"][0]["error"])

    def test_a_failure_deleting_the_file_itself_still_counts_as_removed(self):
        client = FakeClient(lambda n: completed(), files_delete_error=RuntimeError("nope"))
        out = run_openai(client, {"vectorStoreId": "vs_1", "files": [], "deleteFileIds": ["file-a"]})
        self.assertEqual(out["removed"][0]["status"], "removed")

    def test_gemini_deletes_the_document(self):
        client = FakeGeminiClient()
        out = up.run(up.GeminiStore(client, sleep=lambda s: None), {"vectorStoreId": "fileSearchStores/s", "files": [], "deleteFileIds": ["fileSearchStores/s/documents/old"]})
        self.assertEqual(out["removed"], [{"fileId": "fileSearchStores/s/documents/old", "status": "removed", "error": None}])
        self.assertEqual(client.deleted, [("fileSearchStores/s/documents/old", {"force": True})])

    def test_gemini_reports_a_failed_delete(self):
        client = FakeGeminiClient(delete_error=RuntimeError("denied"))
        out = up.run(up.GeminiStore(client, sleep=lambda s: None), {"vectorStoreId": "fileSearchStores/s", "files": [], "deleteFileIds": ["fileSearchStores/s/documents/old"]})
        self.assertEqual(out["removed"][0]["status"], "failed")
        self.assertIn("denied", out["removed"][0]["error"])

    def test_no_removed_key_without_deleteFileIds(self):
        out = run_openai(FakeClient(lambda n: completed()), {"vectorStoreId": "vs_1", "files": []})
        self.assertNotIn("removed", out)

    def test_deleteFileIds_must_be_a_list(self):
        with self.assertRaises(ValueError):
            run_openai(FakeClient(lambda n: completed()), {"vectorStoreId": "vs_1", "files": [], "deleteFileIds": "file-a"})


class DetectProvider(unittest.TestCase):
    def test_keys(self):
        self.assertEqual(up.detect_provider("sk-abc"), "openai")
        self.assertEqual(up.detect_provider("sk-proj-abc"), "openai")
        self.assertEqual(up.detect_provider(" AIzaSyX\n"), "gemini")
        self.assertEqual(up.detect_provider("AQ.Ab8Example"), "gemini")

    def test_unknown_key_names_api_key(self):
        for key in ("", "abc", "Bearer sk-abc"):
            with self.assertRaisesRegex(ValueError, "API_KEY"):
                up.detect_provider(key)


class FakeGeminiClient:
    """Just enough of google.genai.Client for GeminiStore."""

    def __init__(self, pending_polls=0, error=None, delete_error=None):
        self.created = 0
        self.uploads = []
        self.deleted = []
        self.polls = 0
        self._pending = pending_polls
        self._error = error
        self._delete_error = delete_error
        self.file_search_stores = SimpleNamespace(
            create=self._create,
            upload_to_file_search_store=self._upload,
            documents=SimpleNamespace(delete=self._delete),
        )
        self.operations = SimpleNamespace(get=self._poll)

    def _create(self, **kwargs):
        self.created += 1
        return SimpleNamespace(name="fileSearchStores/new")

    def _operation(self, done):
        response = SimpleNamespace(document_name="fileSearchStores/s/documents/doc-1")
        return SimpleNamespace(done=done, error=self._error if done else None, response=response if done else None)

    def _upload(self, file, file_search_store_name, config):
        self.uploads.append((file, file_search_store_name, config))
        return self._operation(self._pending == 0)

    def _poll(self, operation):
        self.polls += 1
        return self._operation(self.polls >= self._pending)

    def _delete(self, name, config):
        if self._delete_error:
            raise self._delete_error
        self.deleted.append((name, config))


class GeminiTests(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        self.path = os.path.join(self.tmp.name, "a.md")
        with open(self.path, "w", encoding="utf-8") as fh:
            fh.write("x" * 3200)  # 800 tokens: one chunk of 400 + overlap 40 -> 1 + ceil(400/360) = 3

    def _run(self, client, entry=None, **payload):
        store = up.GeminiStore(client, sleep=lambda s: None)
        entry = {"path": self.path, "name": "a.md", **(entry or {})}
        return up.run(store, {"files": [entry], **payload})

    def test_uploads_with_chunking_and_metadata_and_reports_the_document_name(self):
        client = FakeGeminiClient()
        out = self._run(client, {"attributes": {"url": "u"}}, vectorStoreId="fileSearchStores/s")
        r = out["results"][0]
        self.assertEqual((r["status"], r["fileId"], r["usageBytes"], r["estimatedChunks"]), ("uploaded", "fileSearchStores/s/documents/doc-1", 3200, 3))
        file, store, config = client.uploads[0]
        self.assertEqual((file, store), (self.path, "fileSearchStores/s"))
        self.assertEqual(config["display_name"], "a.md")
        self.assertEqual(config["chunking_config"]["white_space_config"], {"max_tokens_per_chunk": 400, "max_overlap_tokens": 40})
        self.assertEqual(config["custom_metadata"], [{"key": "url", "string_value": "u"}])
        self.assertEqual(client.created, 0)
        self.assertFalse(out["vectorStoreCreated"])

    def test_creates_a_store_when_no_id_is_given(self):
        client = FakeGeminiClient()
        out = self._run(client)
        self.assertEqual((out["vectorStoreId"], out["vectorStoreCreated"]), ("fileSearchStores/new", True))
        self.assertEqual(client.uploads[0][1], "fileSearchStores/new")

    def test_waits_for_indexing_to_finish(self):
        client = FakeGeminiClient(pending_polls=3)
        out = self._run(client, vectorStoreId="fileSearchStores/s")
        self.assertEqual(out["uploaded"], 1)
        self.assertEqual(client.polls, 3)

    def test_ingestion_error_is_a_failure(self):
        out = self._run(FakeGeminiClient(error="unsupported file"), vectorStoreId="fileSearchStores/s")
        self.assertEqual(out["results"][0]["status"], "failed")
        self.assertIn("unsupported file", out["results"][0]["error"])

    def test_gives_up_when_indexing_never_finishes(self):
        client = FakeGeminiClient(pending_polls=10**9)
        out = self._run(client, vectorStoreId="fileSearchStores/s")
        self.assertEqual(out["failed"], 1)
        self.assertIn("did not finish", out["results"][0]["error"])

    def test_replaces_the_old_document_after_success(self):
        client = FakeGeminiClient()
        self._run(client, {"replaceFileId": "fileSearchStores/s/documents/old"}, vectorStoreId="fileSearchStores/s")
        self.assertEqual(client.deleted, [("fileSearchStores/s/documents/old", {"force": True})])

    def test_keeps_the_old_document_when_upload_fails(self):
        client = FakeGeminiClient(error="boom")
        self._run(client, {"replaceFileId": "fileSearchStores/s/documents/old"}, vectorStoreId="fileSearchStores/s")
        self.assertEqual(client.deleted, [])

    def test_failing_to_delete_the_old_document_is_not_fatal(self):
        client = FakeGeminiClient(delete_error=RuntimeError("nope"))
        out = self._run(client, {"replaceFileId": "fileSearchStores/s/documents/old"}, vectorStoreId="fileSearchStores/s")
        self.assertEqual(out["uploaded"], 1)


if __name__ == "__main__":
    unittest.main()
