import os
import sys
import tempfile
import unittest
from types import SimpleNamespace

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


def completed(fid="file-new", size=3200):
    return SimpleNamespace(id=fid, status="completed", usage_bytes=size, last_error=None)


class EstimateChunks(unittest.TestCase):
    def test_small_file_is_one_chunk(self):
        self.assertEqual(up.estimate_chunks(100), 1)
        self.assertEqual(up.estimate_chunks(3200), 1)  # exactly 800 tokens

    def test_overlap_stride(self):
        # 1600 tokens -> 1 + ceil(800/400) = 3
        self.assertEqual(up.estimate_chunks(6400), 3)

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
        out = up.run(client, {
            "vectorStoreId": "vs_1",
            "files": [{"path": self._file("a.md"), "name": "a.md", "attributes": {"url": "u"}}],
        })
        self.assertEqual((out["uploaded"], out["failed"]), (1, 0))
        r = out["results"][0]
        self.assertEqual((r["status"], r["fileId"], r["usageBytes"], r["estimatedChunks"]), ("uploaded", "file-1", 6400, 3))
        self.assertEqual(client.vs_files.uploaded[0], ("vs_1", "a.md", {"attributes": {"url": "u"}}))

    def test_replaces_old_file_after_success(self):
        client = FakeClient(lambda n: completed("file-new"))
        up.run(client, {"vectorStoreId": "vs_1",
                        "files": [{"path": self._file("a.md"), "name": "a.md", "replaceFileId": "file-old"}]})
        self.assertEqual(client.vs_files.deleted, [("vs", "file-old", "vs_1")])
        self.assertEqual(client.deleted_files, ["file-old"])

    def test_keeps_old_file_when_upload_fails(self):
        client = FakeClient(lambda n: RuntimeError("boom"))
        out = up.run(client, {"vectorStoreId": "vs_1",
                              "files": [{"path": self._file("a.md"), "name": "a.md", "replaceFileId": "file-old"}]})
        self.assertEqual(out["failed"], 1)
        self.assertIn("boom", out["results"][0]["error"])
        self.assertEqual(client.vs_files.deleted, [])
        self.assertEqual(client.deleted_files, [])

    def test_one_failure_does_not_stop_others(self):
        def behaviour(name):
            return RuntimeError("bad") if name == "a.md" else completed("file-b")
        client = FakeClient(behaviour)
        out = up.run(client, {"vectorStoreId": "vs_1", "files": [
            {"path": self._file("a.md"), "name": "a.md"},
            {"path": self._file("b.md"), "name": "b.md"},
        ]})
        self.assertEqual([r["status"] for r in out["results"]], ["failed", "uploaded"])
        self.assertEqual((out["uploaded"], out["failed"]), (1, 1))

    def test_non_completed_status_is_failure(self):
        bad = SimpleNamespace(id="file-x", status="failed", usage_bytes=0,
                              last_error=SimpleNamespace(message="unsupported"))
        out = up.run(FakeClient(lambda n: bad), {"vectorStoreId": "vs_1",
                     "files": [{"path": self._file("a.md"), "name": "a.md"}]})
        self.assertEqual(out["results"][0]["status"], "failed")
        self.assertIn("unsupported", out["results"][0]["error"])

    def test_missing_local_file_is_reported(self):
        out = up.run(FakeClient(lambda n: completed()), {"vectorStoreId": "vs_1",
                     "files": [{"path": os.path.join(self.tmp.name, "nope.md"), "name": "nope.md"}]})
        self.assertEqual(out["failed"], 1)

    def test_delete_failure_of_old_file_is_not_fatal(self):
        client = FakeClient(lambda n: completed("file-new"), files_delete_error=RuntimeError("nope"))
        out = up.run(client, {"vectorStoreId": "vs_1",
                              "files": [{"path": self._file("a.md"), "name": "a.md", "replaceFileId": "file-old"}]})
        self.assertEqual(out["uploaded"], 1)

    def test_invalid_payload(self):
        with self.assertRaises(ValueError):
            up.run(FakeClient(lambda n: completed()), {"vectorStoreId": "vs_1"})

    def test_uses_the_given_vector_store_without_creating_one(self):
        client = FakeClient(lambda n: completed())
        out = up.run(client, {"vectorStoreId": "vs_1",
                              "files": [{"path": self._file("a.md"), "name": "a.md"}]})
        self.assertEqual(client.created_stores, [])
        self.assertEqual((out["vectorStoreId"], out["vectorStoreCreated"]), ("vs_1", False))

    def test_creates_a_vector_store_when_no_id_is_given(self):
        client = FakeClient(lambda n: completed())
        out = up.run(client, {"files": [{"path": self._file("a.md"), "name": "a.md"}]})
        self.assertEqual(client.created_stores, [{}])
        self.assertEqual((out["vectorStoreId"], out["vectorStoreCreated"]), ("vs_new", True))
        self.assertEqual(client.vs_files.uploaded[0][0], "vs_new")  # files go into the new store

    def test_empty_id_counts_as_missing(self):
        client = FakeClient(lambda n: completed())
        out = up.run(client, {"vectorStoreId": "", "files": []})
        self.assertTrue(out["vectorStoreCreated"])

    def test_creation_failure_is_not_swallowed(self):
        client = FakeClient(lambda n: completed())
        client.vector_stores.create = lambda **kw: (_ for _ in ()).throw(RuntimeError("quota"))
        with self.assertRaises(RuntimeError):
            up.run(client, {"files": [{"path": self._file("a.md"), "name": "a.md"}]})


if __name__ == "__main__":
    unittest.main()
