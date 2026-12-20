"""Only synthetic local documents. Never touch the user's library."""

import json
import shutil
import sys
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parents[2] / "packages/dsh-alcor-secretary"))
from business import knowledge_finder as finder
from business.knowledge import Knowledge


class Finder(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.root = Path(tmp.name).resolve()
        (self.root / "business").mkdir()
        self.docs = self.root / "中文"
        self.docs.mkdir()
        self.file = self.docs / "手册.md"
        self.file.write_text("# Introduction\n\nCS204X 梯度下降法是优化算法。")
        self.lib = Knowledge(self.root / "business/knowledge.sqlite3")
        self.addCleanup(lambda: self.lib.close())

    def call(self, op, workspace="A", actor="owner", **args):
        return self.lib.invoke(op, args, None, actor=actor, workspaceId=workspace)

    def scan(self):
        finder.scan(self.lib.db)

    def add(self):
        grant = self.call("finder_add", path=str(self.docs), folder=True)
        self.scan()
        return grant["id"]

    def hits(self, query="CS204X", workspace="A"):
        return self.call("search", workspace, "agent", query=query)["items"]

    def test_permission_before_dense_retrieval_and_filters(self):
        from struct import pack

        self.lib.semantic.close()
        self.file.write_text("The dolphins return in winter.")
        root = self.add()
        db = self.lib.db
        batch = finder.vector_batch(db, "en", "test")
        self.assertEqual(len(batch), 1)
        vector = pack("ff", 1.0, 0.0)
        with db:
            db.execute("INSERT INTO embeddings VALUES(?,?,?)", (batch[0]["digest"], "test", vector))
        self.lib.semantic.cache["test", "cetaceans"] = vector
        self.lib.semantic.models = {"en": "test"}
        self.assertTrue(self.hits("cetaceans"))
        self.assertFalse(self.hits("cetaceans", "B"))
        self.assertFalse(self.call("search", query="dolphins", tag="tag")["items"])
        self.assertFalse(self.call("search", query="dolphins", collection="")["items"])
        self.call("finder_revoke", id=root)
        self.assertFalse(self.hits("cetaceans"))
        self.assertFalse(finder.vector_batch(db, "en", "test2"))
        self.assertFalse(db.execute("SELECT 1 FROM embeddings").fetchone())

    def test_upgrade_snapshot_and_rollback(self):
        import base64
        import hashlib

        from business import storage

        old = self.call(
            "store_file",
            title="原稿",
            kind="text",
            filename="old.md",
            text="批注",
            content=base64.b64encode(b"old").decode(),
            pages=["old"],
        )
        doc = self.call(
            "save", title="笔记", text="[[原稿]]", collection="学习", tags=["数学"], source_ids=[old["id"]]
        )
        self.call("edit", id=doc["id"], revision=1, title="笔记", text="第二版 [[原稿]]", tags=["数学"])

        def stable():
            names = [
                r[0]
                for r in self.lib.db.execute(
                    "SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'finder_%' AND name NOT LIKE '%fts%' AND name NOT LIKE 'vector_%' AND name NOT IN ('embeddings','sqlite_sequence')"
                )
            ]
            return {
                name: hashlib.sha256(
                    repr(
                        sorted(str(tuple(r)) for r in self.lib.db.execute('SELECT * FROM "' + name + '"'))
                    ).encode()
                ).hexdigest()
                for name in names
            }

        fingerprint = stable()
        with self.lib.db:
            for name in ("finder_fts", "finder_chunks", "finder_pages", "finder_docs", "finder_roots"):
                self.lib.db.execute("DROP TABLE " + name)
        self.lib.close()
        path = self.root / "business/knowledge.sqlite3"
        with patch.object(storage, "snapshot", side_effect=OSError("no space")):
            with self.assertRaises(OSError):
                Knowledge(path)
        self.lib = Knowledge(path)
        self.assertEqual(stable(), fingerprint)
        (backup,) = list((self.root / "backups").glob("upgrade-*.zip"))
        self.call("save", title="新资料", text="later")
        self.lib.close()
        storage.queue(self.root, backup.name)
        storage.apply_pending(self.root)
        self.lib = Knowledge(path)
        self.assertEqual(stable(), fingerprint)
        self.assertEqual(self.call("read", id=doc["id"], revision=1)["text"], "[[原稿]]")

    def test_move_during_ranking_is_not_returned(self):
        self.add()

        def move(*args, **kwargs):
            if "assets" in kwargs:
                self.file.rename(self.root / "elsewhere.md")
            return []

        with patch.object(self.lib.semantic, "nearest", side_effect=move):
            self.assertFalse(self.hits("梯度下降"))

    def test_budget_clear_and_rebuild(self):
        root = self.add()
        self.file.write_text("NEXT123")
        with patch.object(finder, "MAX_CACHE", 1):
            self.scan()
        self.assertFalse(self.hits("NEXT123") or self.hits())
        self.call("finder_retry", id=root)
        self.scan()
        self.assertTrue(self.hits("NEXT123"))
        with self.lib.db:
            finder.invalidate(self.lib.db)
        self.assertFalse(self.hits("NEXT123"))
        self.call("finder_retry", id=root)
        self.scan()
        self.assertTrue(self.hits("NEXT123"))

    def test_move_version_replacement_and_revoke(self):
        root = self.add()
        a = self.hits()[0]
        self.assertNotIn(str(self.root), json.dumps(a))
        self.assertFalse(self.hits(workspace="B"))
        ref = dict(id=a["id"], revision=a["revision"], page=a["page"])
        self.assertIn("梯度", self.call("read", "A", "agent", **ref)["text"])
        self.call("finder_note", **ref, text="personal")
        for action, args in [
            ("finder_add", dict(path=str(self.docs), folder=True)),
            ("finder_revoke", dict(id=root)),
            ("finder_target", ref),
        ]:
            with self.assertRaises(ValueError):
                self.call(action, "A", "agent", **args)
        with self.assertRaises(ValueError):
            self.call("read", "B", "agent", **ref)
        self.file = self.file.rename(self.docs / "改名.md")
        self.assertFalse(self.hits())
        self.scan()
        self.assertEqual(self.hits()[0]["id"], a["id"])
        self.file.write_text("NEW444 changed")
        self.assertFalse(self.hits())
        self.scan()
        self.assertEqual(self.hits("NEW444")[0]["id"], a["id"])
        with self.assertRaises(ValueError):
            self.call("read", **ref)
        outside = self.file.rename(self.root / "old.md")
        self.file.write_text("NO111")
        self.scan()
        self.assertFalse(self.hits("NEW444") or self.hits("NO111"))
        self.file.unlink()
        self.file.symlink_to(outside)
        self.scan()
        self.assertFalse(self.hits("NEW444"))
        self.file.unlink()
        outside.rename(self.file)
        self.scan()
        self.assertTrue(self.hits("NEW444"))
        self.call("finder_revoke", id=root)
        self.assertFalse(self.hits("NEW444"))
        self.assertEqual(self.lib.db.execute("select note from finder_docs").fetchone()[0], "personal")
        self.assertTrue(self.file.exists())

    def test_dedup_restart_and_unchanged_files(self):
        shutil.copy(self.file, self.docs / "copy.txt")
        grant = self.add()
        self.assertEqual(len(self.hits()), 2)
        self.assertEqual(self.lib.db.execute("select count(*) from finder_pages").fetchone()[0], 1)
        self.lib.close()
        self.lib = Knowledge(self.root / "business/knowledge.sqlite3")
        with patch.object(finder, "parse", side_effect=AssertionError):
            self.scan()
        self.assertEqual(len(self.hits()), 2)
        self.call("finder_pause", id=grant)
        self.assertFalse(self.hits())
        self.call("finder_retry", id=grant)
        self.scan()
        self.assertTrue(self.hits())

    def test_backup_cannot_reauthorize_or_restore_external_text(self):
        import zipfile

        from business import storage

        grant = self.add()
        a = self.hits()[0]
        self.call("finder_note", id=a["id"], revision=a["revision"], text="保留批注")
        saved = self.lib.invoke("save", dict(title="单独的笔记", text="ABC888"), None, workspaceId="A")
        self.lib.close()
        backup = storage.snapshot(self.root)
        with zipfile.ZipFile(backup) as z:
            self.assertNotIn(b"cs204x", z.read("business/knowledge.sqlite3").lower())
        storage.main(self.root, dict(action="clear"))
        storage.queue(self.root, backup.name)
        storage.apply_pending(self.root)
        self.lib = Knowledge(self.root / "business/knowledge.sqlite3")
        self.assertEqual(self.call("read", id=saved["id"])["text"], "ABC888")
        self.assertFalse(self.hits())
        self.assertEqual(self.call("finder_list")[0]["docs"][0]["note"], "保留批注")
        with self.assertRaises(ValueError):
            self.call("finder_retry", id=grant)
        self.add()
        self.assertEqual(self.hits()[0]["id"], a["id"])

    def test_retry_recovers_alternating_empty_pages_only_for_identical_pdf(self):
        from types import SimpleNamespace

        self.file.unlink()
        path = self.docs / "scan.pdf"
        path.write_bytes(b"%PDF-1.6")
        self.lib.semantic.close()

        def batch(pages, failed):
            return SimpleNamespace(stdout=json.dumps(dict(total=len(pages), pages=pages, failedPages=failed)))

        with patch("business.knowledge_parser.subprocess.run", return_value=batch(["FIRST19", "", "END93"], [2])):
            root = self.add()
        issue = self.call("finder_list")[0]["docs"][0]["issue"]
        self.assertIn("第 2 页", issue)
        self.call("finder_retry", id=root)
        with patch("business.knowledge_parser.subprocess.run", return_value=batch(["", "SECOND42", "END93"], [1])):
            self.scan()
        self.assertEqual(self.hits("FIRST19")[0]["page"], 1)
        self.assertEqual(self.hits("SECOND42")[0]["page"], 2)
        self.assertFalse(self.call("finder_list")[0]["docs"][0]["issue"])
        path.write_bytes(b"%PDF-1.6 changed")
        self.call("finder_retry", id=root)
        with patch("business.knowledge_parser.subprocess.run", return_value=batch(["", "OTHER80"], [])):
            self.scan()
        self.assertFalse(self.hits("FIRST19"))
        self.assertEqual(self.hits("OTHER80")[0]["page"], 2)

    def test_retry_after_no_readable_pages(self):
        from types import SimpleNamespace

        self.file.unlink()
        (self.docs / "scan.pdf").write_bytes(b"%PDF-1.6")
        self.lib.semantic.close()
        with patch("business.knowledge_parser.subprocess.run", return_value=SimpleNamespace(
            stdout=json.dumps(dict(total=1, pages=[""], failedPages=[1]))
        )):
            root = self.add()
        self.call("finder_retry", id=root)
        with patch("business.knowledge_parser.subprocess.run", return_value=SimpleNamespace(
            stdout=json.dumps(dict(total=1, pages=["BACK78"]))
        )):
            self.scan()
        self.assertEqual(self.hits("BACK78")[0]["page"], 1)

    def test_failed_image_helper_only_retries_on_request(self):
        import subprocess
        from types import SimpleNamespace

        self.file.unlink()
        (self.docs / "image.png").write_bytes(b"synthetic")
        self.lib.semantic.close()
        with patch("business.knowledge_parser.subprocess.run", side_effect=subprocess.CalledProcessError(1, "local")):
            root = self.add()
        with patch("business.knowledge_parser.subprocess.run", return_value=SimpleNamespace(
            stdout=json.dumps(["IMAGE87"])
        )) as helper:
            self.scan()
            helper.assert_not_called()
            self.call("finder_retry", id=root)
            self.scan()
        self.assertEqual(self.hits("IMAGE87")[0]["page"], 1)

    def test_timeouts_can_retry_and_keep_verified_pages(self):
        import subprocess
        from types import SimpleNamespace

        self.file.unlink()
        (self.docs / "scan.pdf").write_bytes(b"%PDF-1.6")

        def page(text, total=2):
            return SimpleNamespace(stdout=json.dumps(dict(total=total, pages=[text])))

        timeout = subprocess.TimeoutExpired("local", 45)
        self.lib.semantic.close()
        with patch("business.knowledge_parser.subprocess.run", side_effect=[page("CS204X")] + [timeout] * 4):
            root = self.add()
        self.assertIn("超时", self.call("finder_list")[0]["docs"][0]["issue"])
        self.assertTrue(self.hits())
        for batch in ([timeout] * 4, [page("CS204X"), page("MORE22")]):
            self.call("finder_retry", id=root)
            with patch("business.knowledge_parser.subprocess.run", side_effect=batch):
                self.scan()
            self.assertTrue(self.hits())
        self.assertEqual(self.hits("MORE22")[0]["page"], 2)

    def test_partial_cancel_and_references(self):
        root = self.add()
        hit = self.hits()[0]
        ref = {k: hit[k] for k in ("id", "revision", "page")}

        def refs():
            return self.lib.invoke(
                "resolve_references", {"items": [ref]}, None, workspaceId="A", sessionId="personal"
            )["items"]

        self.assertEqual(refs()[0]["id"], hit["id"])
        self.file.write_bytes(b"\xff\xff")
        self.scan()
        self.assertFalse(self.hits() or refs())
        self.assertTrue(self.lib.db.execute("select 1 from finder_pages").fetchone())
        self.file.write_text("XYZ770")

        def cancel(data, suffix, tick):
            self.call("finder_pause", id=root)
            tick(0, 0)

        with patch.object(finder, "parse", side_effect=cancel):
            self.scan()
        self.assertFalse(self.hits("XYZ770"))
        self.call("finder_retry", id=root)
        self.scan()
        self.assertTrue(self.hits("XYZ770"))
        self.assertFalse(refs())
        self.assertEqual(self.file.read_text(), "XYZ770")

    def test_single_file_offline_rename_and_scope(self):
        row = self.call("finder_add", path=str(self.file), folder=False)
        self.scan()
        uid = self.hits()[0]["id"]
        new = self.file.rename(self.root / "renamed.md")
        self.scan()
        self.assertFalse(self.hits())
        self.file.write_text("NEW001")
        with self.assertRaises(ValueError):
            self.call("finder_add", path=str(self.file), folder=False, id=row["id"])
        self.call("finder_add", path=str(new), folder=False, id=row["id"])
        self.scan()
        self.assertEqual(self.hits()[0]["id"], uid)
        self.assertFalse(self.hits("NEW001"))
        self.assertEqual(self.call("finder_list", "B"), [])

    def test_ooxml_order_rows_and_encrypted_or_bad_input(self):
        import zipfile
        from io import BytesIO

        from business.knowledge_parser import parse

        def extract(ext, files):
            buf = BytesIO()
            with zipfile.ZipFile(buf, "w") as archive:
                for name, body in files.items():
                    archive.writestr(name, body)
            data = buf.getvalue()
            positions = parse(data, ext, lambda *_: None)[0]
            from base64 import b64encode

            doc = self.call(
                "store_file", title="材料", filename="test" + ext, kind="text", content=b64encode(data).decode()
            )
            for i, (label, body) in enumerate(positions, 1):
                self.assertEqual(self.call("read", id=doc["id"], page=i)["text"], label + "\n" + body)
            return positions

        slides = {
            "ppt/presentation.xml": '<root xmlns:r="ids"><sldId r:id="b"/><sldId r:id="a"/></root>',
            "ppt/_rels/presentation.xml.rels": '<r><i Id="a" Target="slides/1.xml"/><i Id="b" Target="slides/2.xml"/></r>',
            "ppt/slides/1.xml": "<slide><p><t>Hello</t></p></slide>",
            "ppt/slides/2.xml": "<slide><p><t>中文</t></p></slide>",
        }
        self.assertEqual(extract(".pptx", slides), [("幻灯片 1", "中文"), ("幻灯片 2", "Hello")])
        self.assertIn("第 2 段", extract(".docx", {"word/document.xml": "<doc><p/><p><t>Math</t></p></doc>"})[0][0])
        workbook = {
            "xl/workbook.xml": '<root xmlns:r="ids"><sheet r:id="a" name="测试"/></root>',
            "xl/_rels/workbook.xml.rels": '<r><i Id="a" Target="worksheets/1.xml"/></r>',
            "xl/worksheets/1.xml": '<sheet><row r="7"><c r="A7" t="s"><v>0</v></c></row><mergeCell ref="A7:B7"/></sheet>',
            "xl/sharedStrings.xml": "<root><si><t>Formula</t></si></root>",
        }
        self.assertEqual(extract(".xlsx", workbook), [("工作表 测试 · 第 7 行", "A7:B7 Formula")])
        with self.assertRaises(ValueError):
            extract(".docx", {"word/document.xml": "<!DOCTYPE foo><doc/>"})
        self.assertIn("预算", parse(b"a" * (6 * 1024**2), ".txt", lambda *_: None)[1])


if __name__ == "__main__":
    unittest.main()
