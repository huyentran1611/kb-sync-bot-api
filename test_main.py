import os
import tempfile
import unittest
from pathlib import Path
from unittest import mock

import main
from main import article_action, article_hash, article_slug, assign_filenames, build_document, remote_index


class DocumentTests(unittest.TestCase):
    def test_build_document_removes_navigation_and_normalizes_links(self):
        document = build_document(
            "  Video Setup  ",
            "https://support.example.com/articles/1",
            '<nav>Navigation</nav><h2>Steps</h2><a href="/guide">Guide</a>',
        )
        self.assertIn("# Video Setup\n\nArticle URL: https://support.example.com/articles/1", document)
        self.assertIn("## Steps", document)
        self.assertIn("[Guide](https://support.example.com/guide)", document)
        self.assertNotIn("Navigation", document)

    def test_code_blocks_survive(self):
        document = build_document("T", "https://x.test/a", "<pre><code>npm run sync</code></pre>")
        self.assertIn("```", document)
        self.assertIn("npm run sync", document)

    def test_invalid_links_keep_their_text(self):
        document = build_document("Title", "https://example.com", '<a href="javascript:void(0)">Read this</a>')
        self.assertIn("Read this", document)
        self.assertNotIn("javascript:", document)


class DeltaTests(unittest.TestCase):
    def test_action_is_added_updated_or_skipped(self):
        self.assertEqual(article_action(None, "new"), "added")
        self.assertEqual(article_action({"fileId": "f", "attributes": {"hash": "old"}}, "new"), "updated")
        self.assertEqual(article_action({"fileId": "f", "attributes": {"hash": "same"}}, "same"), "skipped")

    def test_hash_and_slug_are_stable(self):
        self.assertEqual(article_hash("content"), article_hash("content"))
        self.assertEqual(article_slug("Hướng dẫn video!"), "huong-dan-video")
        self.assertEqual(article_slug("!!!"), "article")

    def test_same_slug_gets_the_article_id(self):
        names = assign_filenames([{"id": "1", "title": "Setup"}, {"id": "2", "title": "Setup"}, {"id": "3", "title": "Other"}])
        self.assertEqual(names, {"1": "setup-1.md", "2": "setup-2.md", "3": "other.md"})

    def test_remote_index_ignores_files_without_article_id(self):
        docs = [{"fileId": "a", "attributes": {"article_id": "7"}}, {"fileId": "b", "attributes": {}}]
        self.assertEqual(list(remote_index(docs)), ["7"])


class FakeStore:
    """In-memory vector store: what the job reads back is exactly what it uploaded."""

    def __init__(self):
        self.docs = {}
        self.deleted = []

    def find_store(self, name):
        return "vs_1" if getattr(self, "created", False) else None

    def create_store(self, name=None):
        self.created = True
        return "vs_1"

    def list_documents(self, store_id):
        return [{"fileId": f, "attributes": a} for f, a in self.docs.items()]

    def upload(self, store_id, path, name, attributes):
        file_id = f"file-{len(self.docs) + len(self.deleted) + 1}"
        self.docs[file_id] = attributes
        return file_id, 10, 1

    def delete_previous(self, store_id, file_id):
        self.docs.pop(file_id)
        self.deleted.append(file_id)

    def remove(self, store_id, file_id):
        self.docs.pop(file_id)


class RunJobTests(unittest.TestCase):
    def run_once(self, store, articles, tmp, **extra_env):
        env = {"API_KEY": "sk-test", "ARTICLES_STORAGE_PATH": tmp, **extra_env}
        with mock.patch.dict(os.environ, env), mock.patch.object(main, "load_dotenv"), \
                mock.patch.object(main, "fetch_articles", return_value=articles), \
                mock.patch.object(main, "make_store", return_value=store):
            return main.run_job()

    def test_second_run_uploads_only_the_delta(self):
        store = FakeStore()
        articles = [
            {"id": "1", "title": "One", "url": "https://x.test/1", "html": "<p>a</p>"},
            {"id": "2", "title": "Two", "url": "https://x.test/2", "html": "<p>b</p>"},
        ]
        with tempfile.TemporaryDirectory() as tmp:
            first = self.run_once(store, articles, tmp)
            self.assertEqual((first["added"], first["updated"], first["skipped"]), (2, 0, 0))
            self.assertEqual(first["files_embedded"], 2)

            second = self.run_once(store, articles, tmp)
            self.assertEqual((second["added"], second["updated"], second["skipped"]), (0, 0, 2))

            articles[1] = {**articles[1], "html": "<p>changed</p>"}
            articles.append({"id": "3", "title": "Three", "url": "https://x.test/3", "html": "<p>c</p>"})
            third = self.run_once(store, articles, tmp)
            self.assertEqual((third["added"], third["updated"], third["skipped"]), (1, 1, 1))
            self.assertEqual(len(store.deleted), 1)  # the old version of article 2 was replaced
            self.assertTrue((Path(tmp) / "one.md").exists())

    def test_missing_api_key_is_an_error(self):
        with mock.patch.dict(os.environ, {"API_KEY": ""}), mock.patch.object(main, "load_dotenv"):
            self.assertEqual(main.main([]), 1)

    def test_defaults_need_only_the_api_key(self):
        with mock.patch.dict(os.environ, {"API_KEY": "AQ.abc"}, clear=True), mock.patch.object(main, "load_dotenv"):
            config = main.read_config()
        self.assertEqual(config["limit"], 50)
        self.assertEqual(config["store_name"], "optibot-docs")


if __name__ == "__main__":
    unittest.main()
