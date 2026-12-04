import json
from pathlib import Path
import tempfile
import threading
import unittest
from concurrent.futures import ThreadPoolExecutor
from http.server import ThreadingHTTPServer
from urllib.error import HTTPError
from urllib.request import Request, urlopen
from unittest.mock import patch

from proofreader import storage
from proofreader.glossary import GlossaryText, normalize_entries
from proofreader.server import Handler, translation_settings
from proofreader.translation import _llm_request, _ollama_request, stream_translate, translate
from proofreader.translation_prompts import prompt_messages


TERMS = [
    {"source": "memory retrieval", "target": "记忆检索", "note": "智能体记忆操作"},
    {"source": "memory", "target": "记忆"},
    {"source": "US", "target": "美国", "caseSensitive": True},
    {"source": "ExampleModel", "target": "ExampleModel"},
]


class GlossaryTranslationTests(unittest.TestCase):
    def test_normalization_and_duplicates(self):
        self.assertEqual(normalize_entries([{"source": "", "target": ""}]), [])
        with self.assertRaises(ValueError):
            normalize_entries([{"source": "memory", "target": ""}])
        with self.assertRaises(ValueError):
            normalize_entries([{"source": "Memory", "target": "甲"}, {"source": "memory", "target": "乙"}])
        self.assertEqual(len(normalize_entries([{"source": "US", "target": "美国", "caseSensitive": True}, {"source": "us", "target": "我们", "caseSensitive": True}])), 2)

    def test_longest_terms_case_boundaries_and_protected_regions(self):
        source = "Memory retrieval improves memory, not memories or workingmemory. US helps us. ExampleModel. $memory$ `memory` \\cite{memory}\n% memory comment\n\\textbf{memory}"
        glossary = GlossaryText(source, TERMS, "tex")
        self.assertEqual([entry[2]["target"] for entry in glossary.matches], ["记忆检索", "记忆", "美国", "ExampleModel", "记忆"])
        self.assertIn("$memory$", glossary.text)
        self.assertIn("% memory comment", glossary.text)
        self.assertIn("\\cite{memory}", glossary.text)

    def test_phrase_soft_break_is_allowed_but_not_a_new_paragraph(self):
        entries = TERMS[:1]
        self.assertEqual(len(GlossaryText("memory\n retrieval", entries).matches), 1)
        self.assertEqual(len(GlossaryText("memory\n\nretrieval", entries).matches), 0)

    def test_conventional_api_restores_terms_without_formula_checks(self):
        source = "Memory retrieval improves memory at $p<.001$."
        for provider, function in [("google_free", "_google_free"), ("baidu", "_baidu"), ("google_cloud", "_google_cloud")]:
            def engine(value, *args):
                self.assertIn("$p<.001$", value)
                self.assertNotIn("__KEEP_", value)
                return value.lower().replace("improves", "改进")
            with self.subTest(provider=provider), patch("proofreader.translation." + function, side_effect=engine):
                translated = translate(source, provider=provider, settings={"glossary": TERMS})
                self.assertIn("记忆检索", translated)
                self.assertIn("记忆", translated)
                self.assertNotIn("__TERM_", translated)

    def test_changed_term_markers_fall_back_without_an_error(self):
        calls = []
        def engine(value):
            calls.append(value)
            return "普通译文" if "__TERM_" in value else "译(" + value + ")"
        result = GlossaryText("Use memory and memory.", TERMS).translate(engine)
        self.assertEqual(result.count("记忆"), 2)
        self.assertNotIn("__TERM_", result)
        self.assertGreater(len(calls), 1)

    def test_model_prompt_contains_terms_even_for_custom_templates(self):
        custom = {"system": "", "user": "Translate {{TEXT}}"}
        for profile in ["llm", "ollama", "translategemma"]:
            messages = prompt_messages(profile, "memory retrieval", "zh-CN", custom=custom, glossary=TERMS)
            self.assertEqual(len(messages), 1)
            self.assertIn("记忆检索", messages[0]["content"])
            self.assertIn("智能体记忆操作", messages[0]["content"])
            self.assertIn("Translate memory retrieval", messages[0]["content"])
        settings = {"url": "http://localhost:11434/v1", "model": "qwen3", "glossary": TERMS}
        for request in [_llm_request("memory retrieval", "zh-CN", settings, False), _ollama_request("memory retrieval", "zh-CN", settings, True)]:
            self.assertIn("记忆检索", "\n".join(message["content"] for message in json.loads(request.data)["messages"]))

    def test_only_matching_prose_terms_are_sent_to_model(self):
        received = []
        def model(text, target, settings):
            received.extend(settings["glossary"])
            return text.replace("memory", "记忆")
        with patch("proofreader.translation._llm", side_effect=model):
            translate("memory $US$", provider="llm", settings={"glossary": TERMS})
        self.assertEqual([entry["source"] for entry in received], ["memory"])

    def test_stream_receives_the_same_active_glossary(self):
        def chunks(text, target, settings):
            self.assertEqual(settings["glossary"][0]["target"], "记忆检索")
            return iter(['{"translation":"记忆检索"}'])
        with patch("proofreader.translation._stream_llm_chunks", side_effect=chunks):
            self.assertEqual(list(stream_translate("memory retrieval", settings={"glossary": TERMS}))[-1], "记忆检索")


class GlossaryStorageTests(unittest.TestCase):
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

    def test_create_reload_update_rename_and_delete(self):
        self.assertEqual(storage.load_glossaries(), {})
        storage.save_glossary_preset("论文一", TERMS)
        self.assertTrue((self.directory / "glossaries.json").exists())
        self.assertEqual(storage.load_glossaries()["论文一"][0]["target"], "记忆检索")
        storage.save_glossary_preset("论文二", [{"source": "memory", "target": "回忆"}], "论文一")
        loaded = storage.load_glossaries()
        self.assertNotIn("论文一", loaded)
        self.assertEqual(loaded["论文二"][0]["target"], "回忆")
        self.assertEqual(storage.delete_glossary_preset("论文二"), {})

    def test_names_do_not_overwrite_other_presets_and_parallel_saves_survive(self):
        storage.save_glossary_preset("第一篇", TERMS)
        with self.assertRaises(ValueError):
            storage.save_glossary_preset("第一篇", [])
        with ThreadPoolExecutor(max_workers=2) as executor:
            list(executor.map(lambda name: storage.save_glossary_preset(name, TERMS), ["第二篇", "第三篇"]))
        self.assertEqual(set(storage.load_glossaries()), {"第一篇", "第二篇", "第三篇"})

    def test_http_presets_and_translation_use_latest_saved_entries(self):
        server = ThreadingHTTPServer(("127.0.0.1", 0), Handler)
        worker = threading.Thread(target=server.serve_forever, daemon=True)
        worker.start()
        base = f"http://127.0.0.1:{server.server_port}"
        def request(path, payload=None):
            req = Request(base + path, data=json.dumps(payload).encode() if payload is not None else None, headers={"Content-Type": "application/json"})
            with urlopen(req, timeout=10) as response:
                return json.load(response)
        try:
            self.assertEqual(request("/api/glossaries"), {})
            request("/api/glossaries", {"action": "save", "name": "论文", "entries": TERMS})
            self.assertIn("论文", request("/api/glossaries"))
            request("/api/glossaries", {"action": "save", "name": "论文", "previousName": "论文", "entries": [{"source": "memory", "target": "记忆库"}]})
            received = []
            def model(text, target, **options):
                received.extend(options["settings"]["glossary"])
                return "记忆库"
            with patch("proofreader.server.translate", side_effect=model):
                result = request("/api/translate", {"text": "memory", "glossaryPreset": "论文"})
            self.assertEqual(result["translation"], "记忆库")
            self.assertEqual(received[0]["target"], "记忆库")
            self.assertNotIn("glossary", translation_settings({"settings": {"glossary": TERMS}, "glossaryPreset": ""}))
            self.assertEqual(request("/api/glossaries", {"action": "delete", "name": "论文"}), {})
            with self.assertRaises(HTTPError):
                request("/api/translate/stream", {"text": "memory", "glossaryPreset": "论文"})
        finally:
            server.shutdown()
            server.server_close()
            worker.join()


if __name__ == "__main__":
    unittest.main()
