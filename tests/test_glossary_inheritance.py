import json
from pathlib import Path
import tempfile
import threading
import unittest
from copy import deepcopy
from http.server import ThreadingHTTPServer
from unittest.mock import patch
from urllib.request import Request, urlopen

from proofreader import storage
from proofreader.glossary_library import term
from proofreader.server import Handler, translation_settings


def version(rows):
    return [{**({"id": row["id"]} if row.get("id") else {"source": row["source"], "caseSensitive": row["caseSensitive"]}), "revision": row.get("revision", 0)} for row in rows]


class GlossaryInheritanceTests(unittest.TestCase):
    def setUp(self):
        self.temporary = tempfile.TemporaryDirectory()
        self.directory = Path(self.temporary.name)
        self.patches = [patch.object(storage, "APP_DIR", self.directory), patch.object(storage, "GLOSSARIES_FILE", self.directory / "glossaries.json")]
        for item in self.patches:
            item.start()

    def tearDown(self):
        for item in reversed(self.patches):
            item.stop()
        self.temporary.cleanup()

    def library(self):
        return storage.load_glossary_library()

    def payload(self, name, entries, previous=None):
        return {"name": name, "entries": deepcopy(entries), "previousName": previous, "currentVersion": version(self.library().get(previous, []))}

    def save(self, name, entries, previous=None, scope="self"):
        payload = self.payload(name, entries, previous)
        if scope != "self":
            payload["expected"] = storage.plan_glossary_save(payload)["expected"]
        payload["scope"] = scope
        return storage.save_glossary_library(payload)

    def inherit(self, name, parent, indices=None):
        rows = self.library()[parent]
        entries = []
        for index, row in enumerate(rows):
            if indices is not None and index not in indices:
                continue
            entries.append({**term(row), "inheritedFrom": {"preset": parent, **({"entryId": row["id"]} if row.get("id") else {"source": row["source"], "caseSensitive": row["caseSensitive"]})}})
        return self.save(name, entries)

    def family(self):
        storage.save_glossary_preset("母预设", [{"source": "memory", "target": "记忆"}])
        self.inherit("当前", "母预设")
        self.inherit("兄弟", "母预设")
        self.inherit("下级", "当前")

    def test_legacy_read_is_nonmutating_and_first_save_preserves_visible_data(self):
        legacy = {"旧预设": [{"source": "memory", "target": "记忆"}]}
        path = self.directory / "glossaries.json"
        path.write_text(json.dumps(legacy, ensure_ascii=False), encoding="utf-8")
        original = path.read_bytes()
        self.assertNotIn("id", self.library()["旧预设"][0])
        self.assertEqual(path.read_bytes(), original)
        self.inherit("新预设", "旧预设")
        library = self.library()
        self.assertEqual(library["新预设"][0]["inheritedFrom"], {"preset": "旧预设", "entryId": library["旧预设"][0]["id"]})
        self.assertEqual(storage.load_glossaries()["旧预设"][0]["target"], "记忆")
        self.assertEqual(set(storage.load_glossaries()["旧预设"][0]), {"source", "target", "note", "caseSensitive"})
        self.assertIn("_meta", json.loads(path.read_text(encoding="utf-8"))["旧预设"][0])

    def test_selected_entries_can_be_independent_copies_without_moving_source(self):
        storage.save_glossary_preset("原表", [{"source": "memory", "target": "记忆"}, {"source": "agent", "target": "智能体"}])
        source = deepcopy(self.library()["原表"])
        self.save("摘选", [term(source[1])])
        result = self.library()
        self.assertEqual(result["原表"], source)
        self.assertNotEqual(result["摘选"][0]["id"], source[1]["id"])
        self.assertNotIn("inheritedFrom", result["摘选"][0])

    def test_all_updates_direct_parent_and_siblings_not_lower_generation(self):
        self.family()
        entries = deepcopy(self.library()["当前"])
        entries[0].update(target="记忆库", note="新说明", caseSensitive=True)
        result = self.save("当前", entries, "当前", "all")
        library = self.library()
        for name in ("当前", "母预设", "兄弟"):
            self.assertEqual(library[name][0]["target"], "记忆库")
        self.assertEqual(library["下级"][0]["target"], "记忆")
        self.assertEqual(set(result["syncedPresets"]), {"母预设", "兄弟"})

    def test_parent_only_and_self_only_keep_association(self):
        self.family()
        entries = deepcopy(self.library()["当前"])
        entries[0]["target"] = "独立译法"
        self.save("当前", entries, "当前")
        library = self.library()
        self.assertIn("inheritedFrom", library["当前"][0])
        self.assertEqual(library["母预设"][0]["target"], "记忆")
        entries[0]["target"] = "母项译法"
        self.save("当前", entries, "当前", "parent")
        library = self.library()
        self.assertEqual(library["母预设"][0]["target"], "母项译法")
        self.assertEqual(library["兄弟"][0]["target"], "记忆")
        self.assertEqual(library["下级"][0]["target"], "记忆")

    def test_parent_edit_can_explicitly_update_its_direct_children(self):
        self.family()
        entries = deepcopy(self.library()["母预设"])
        entries[0]["target"] = "父项更新"
        payload = self.payload("母预设", entries, "母预设")
        plan = storage.plan_glossary_save(payload)
        self.assertTrue(plan["hasLinkedChanges"])
        self.assertEqual(plan["parentPresets"], [])
        self.assertEqual(set(plan["allPresets"]), {"当前", "兄弟"})
        self.save("母预设", entries, "母预设", "all")
        self.assertEqual(self.library()["下级"][0]["target"], "记忆")

    def test_sync_only_changed_fields_keeps_other_local_overrides(self):
        self.family()
        entries = deepcopy(self.library()["当前"])
        entries[0]["target"] = "当前专用译法"
        self.save("当前", entries, "当前")
        entries = deepcopy(self.library()["当前"])
        entries[0]["note"] = "新的共用说明"
        self.save("当前", entries, "当前", "all")
        library = self.library()
        self.assertEqual(library["当前"][0]["target"], "当前专用译法")
        for name in ("母预设", "兄弟"):
            self.assertEqual(library[name][0]["target"], "记忆")
            self.assertEqual(library[name][0]["note"], "新的共用说明")
        self.assertEqual(library["下级"][0]["note"], "")

    def test_inherited_new_draft_edit_can_sync_legacy_parent(self):
        path = self.directory / "glossaries.json"
        path.write_text(json.dumps({"母预设": [{"source": "memory", "target": "记忆"}]}), encoding="utf-8")
        entries = [{"source": "memory", "target": "记忆库", "inheritedFrom": {"preset": "母预设", "source": "memory", "caseSensitive": False}}]
        payload = self.payload("子预设", entries)
        plan = storage.plan_glossary_save(payload)
        self.assertTrue(plan["hasLinkedChanges"])
        payload.update(scope="parent", expected=plan["expected"])
        storage.save_glossary_library(payload)
        self.assertEqual(self.library()["母预设"][0]["target"], "记忆库")

    def test_source_rename_uses_entry_identity_and_conflicts_are_atomic(self):
        storage.save_glossary_preset("母", [{"source": "memory", "target": "记忆"}, {"source": "agent", "target": "智能体"}])
        self.inherit("子", "母", [0])
        entries = deepcopy(self.library()["子"])
        identity = entries[0]["id"]
        entries[0]["source"] = "agent"
        original = storage.GLOSSARIES_FILE.read_bytes()
        with self.assertRaisesRegex(ValueError, "冲突"):
            self.save("子", entries, "子", "all")
        self.assertEqual(storage.GLOSSARIES_FILE.read_bytes(), original)
        self.save("子", entries, "子", "self")
        self.assertEqual(self.library()["子"][0]["id"], identity)
        self.assertEqual(self.library()["子"][0]["inheritedFrom"]["entryId"], self.library()["母"][0]["id"])

    def test_stale_confirmations_do_not_overwrite_new_edits_or_new_siblings(self):
        self.family()
        entries = deepcopy(self.library()["当前"])
        entries[0]["target"] = "计划译法"
        payload = self.payload("当前", entries, "当前")
        payload.update(scope="all", expected=storage.plan_glossary_save(payload)["expected"])
        storage.save_glossary_preset("兄弟", [{"source": "memory", "target": "另一个新译法"}], "兄弟")
        saved = storage.GLOSSARIES_FILE.read_bytes()
        with self.assertRaisesRegex(ValueError, "联动"):
            storage.save_glossary_library(payload)
        self.assertEqual(storage.GLOSSARIES_FILE.read_bytes(), saved)
        payload["expected"] = storage.plan_glossary_save(payload)["expected"]
        self.inherit("新增兄弟", "母预设")
        saved = storage.GLOSSARIES_FILE.read_bytes()
        with self.assertRaisesRegex(ValueError, "联动"):
            storage.save_glossary_library(payload)
        self.assertEqual(storage.GLOSSARIES_FILE.read_bytes(), saved)

    def test_current_version_prevents_stale_draft_overwrite(self):
        self.family()
        payload = self.payload("当前", self.library()["当前"], "当前")
        storage.save_glossary_preset("当前", [{"source": "memory", "target": "新值"}], "当前")
        with self.assertRaisesRegex(ValueError, "当前预设"):
            storage.save_glossary_library(payload)

    def test_renaming_and_deleting_parent_preserve_child_contents(self):
        self.family()
        root = self.library()["母预设"]
        identity = root[0]["id"]
        self.save("母预设新名", root, "母预设")
        self.assertEqual(self.library()["当前"][0]["inheritedFrom"], {"preset": "母预设新名", "entryId": identity})
        storage.delete_glossary_preset("母预设新名")
        library = self.library()
        for name in ("当前", "兄弟"):
            self.assertEqual(library[name][0]["target"], "记忆")
            self.assertNotIn("inheritedFrom", library[name][0])
        self.assertEqual(library["下级"][0]["inheritedFrom"]["preset"], "当前")

    def test_removing_rows_is_local_and_keeps_lower_copies(self):
        self.family()
        self.save("当前", [], "当前")
        library = self.library()
        self.assertEqual(library["当前"], [])
        self.assertEqual(library["母预设"][0]["target"], "记忆")
        self.assertEqual(library["兄弟"][0]["target"], "记忆")
        self.assertEqual(library["下级"][0]["target"], "记忆")
        self.assertNotIn("inheritedFrom", library["下级"][0])

    def test_replace_failure_keeps_original_file_and_cleans_temporary(self):
        self.family()
        original = storage.GLOSSARIES_FILE.read_bytes()
        with patch("proofreader.storage.os.replace", side_effect=OSError("测试写入失败")):
            with self.assertRaises(OSError):
                self.save("新表", [{"source": "new", "target": "新"}])
        self.assertEqual(storage.GLOSSARIES_FILE.read_bytes(), original)
        self.assertEqual(list(self.directory.glob(".glossaries-*.tmp")), [])

    def test_invalid_versions_and_missing_sync_confirmation_do_not_write(self):
        self.family()
        payload = self.payload("当前", self.library()["当前"], "当前")
        original = storage.GLOSSARIES_FILE.read_bytes()
        for revision in (False, "0", -1):
            invalid = deepcopy(payload)
            invalid["currentVersion"][0]["revision"] = revision
            with self.assertRaises(ValueError):
                storage.save_glossary_library(invalid)
        with self.assertRaises(ValueError):
            storage.save_glossary_library({**payload, "scope": "all"})
        with self.assertRaises(ValueError):
            storage.plan_glossary_save({**payload, "currentVersion": [None]})
        self.assertEqual(storage.GLOSSARIES_FILE.read_bytes(), original)

    def test_http_library_and_legacy_api_keep_metadata_out_of_translation(self):
        self.family()
        server = ThreadingHTTPServer(("127.0.0.1", 0), Handler)
        worker = threading.Thread(target=server.serve_forever, daemon=True)
        worker.start()
        def request(payload=None):
            req = Request(f"http://127.0.0.1:{server.server_port}/api/glossaries/library", data=json.dumps(payload).encode() if payload else None, headers={"Content-Type": "application/json"})
            with urlopen(req, timeout=10) as response:
                return json.load(response)
        try:
            library = request()
            self.assertIn("id", library["当前"][0])
            entries = deepcopy(library["当前"])
            entries[0]["target"] = "接口新值"
            payload = self.payload("当前", entries, "当前")
            plan = request({**payload, "action": "plan"})
            result = request({**payload, "action": "save", "scope": "all", "expected": plan["expected"]})
            self.assertEqual(result["presets"]["兄弟"][0]["target"], "接口新值")
            settings = translation_settings({"glossaryPreset": "当前"})
            self.assertEqual(settings["glossary"][0]["target"], "接口新值")
            self.assertEqual(set(settings["glossary"][0]), {"source", "target", "note", "caseSensitive"})
        finally:
            server.shutdown()
            server.server_close()
            worker.join()


if __name__ == "__main__":
    unittest.main()
