import json
import unittest
from unittest.mock import patch

from proofreader.translation import TranslationError, TranslationProtectionError, _llm_request, _ollama_request, stream_translate, translate
from proofreader.translation_prompts import DEFAULT_PROMPTS, prompt_messages
from proofreader.translation_protection import ProtectedText


class PromptTests(unittest.TestCase):
    def test_defaults_and_custom_prompts_for_api_and_ollama(self):
        custom = {"system": "Custom rules for {{TARGET_LANGUAGE}}.", "user": "Translate: {{TEXT}}"}
        api = _llm_request("Original {{TARGET_LANGUAGE}}", "zh-CN", {"url": "https://example.test/v1", "model": "model", "prompt": custom}, False)
        messages = json.loads(api.data)["messages"]
        self.assertEqual(messages[0]["content"], "Custom rules for Chinese (Simplified).")
        self.assertEqual(messages[1]["content"], "Translate: Original {{TARGET_LANGUAGE}}")
        native = _ollama_request("Original", "zh-CN", {"model": "qwen3", "prompt": custom}, True)
        self.assertEqual(json.loads(native.data)["messages"][1]["content"], "Translate: Original")
        for profile in DEFAULT_PROMPTS:
            self.assertIn("{{TEXT}}", DEFAULT_PROMPTS[profile]["user"])
            self.assertIn("Do not translate comments", DEFAULT_PROMPTS[profile]["system"] + DEFAULT_PROMPTS[profile]["user"])

    def test_translategemma_stays_single_message_on_both_endpoints(self):
        settings = {"url": "http://localhost:11434/v1", "model": "translategemma:4b", "prompt": {"system": "unused", "user": "Only translate {{TEXT}}"}}
        for request in [_llm_request("Source", "zh-CN", settings, True), _ollama_request("Source", "zh-CN", settings, True)]:
            self.assertEqual(json.loads(request.data)["messages"], [{"role": "user", "content": "Only translate Source"}])
        with self.assertRaises(ValueError):
            prompt_messages("llm", "Source", "zh-CN", custom={"user": "Missing text field"})

    def test_protected_tex_and_markdown_roundtrip(self):
        examples = [
            ("tex", "Here $p<.001$ and \\[S_t = \\alpha + 1\\].\n% Keep this comment.\n\\textbf{Translate this} \\cite[p. 2]{key_2020}. Value 95\\%."),
            ("tex", "Here \\begin{align}a&=b\\\\ c&=d\\end{align} and \\url{https://example.test/x}."),
            ("md", "Here `print('comment')` <!-- Keep this comment. -->\n[//]: # (Keep reference comment)\n```python\n# Keep code comment\nprint(1)\n```\nhttps://example.test/doi 10.1000/test α S_t 95%."),
            ("txt", "Here 95% confidence and $x+1$."),
        ]
        for source_format, original in examples:
            protected = ProtectedText(original, source_format)
            self.assertEqual(protected.restore(protected.text), original)
            self.assertNotIn("Keep this comment", protected.text)
            if source_format == "tex":
                self.assertNotIn("\\textbf", protected.text)
            if "Translate this" in original:
                self.assertIn("Translate this", protected.text)
            for index in range(len(protected.text) + 1):
                visible = protected.restore(protected.text[:index], final=False)
                self.assertNotIn("__KEEP_", visible)

    def test_existing_marker_does_not_collide_and_missing_marker_is_rejected(self):
        original = "Here __KEEP_0__ is literal, and $x$ is math."
        protected = ProtectedText(original)
        self.assertEqual(protected.restore(protected.text), original)
        self.assertNotEqual(protected.prefix, "__KEEP_")
        with self.assertRaises(ValueError):
            protected.restore("translation without protected contents")

    def test_model_providers_use_protected_input(self):
        original = "Here $x$\n% Keep this comment.\nNext."
        for provider, function in [("llm", "_llm"), ("ollama", "_ollama")]:
            def fake(text, *args):
                self.assertNotIn("$x$", text)
                self.assertNotIn("Keep this comment", text)
                return text.replace("Here", "这里").replace("Next", "下一句")
            with self.subTest(provider=provider), patch("proofreader.translation." + function, side_effect=fake):
                result = translate(original, provider=provider, settings={"sourceFormat": "tex"})
                self.assertIn("$x$", result)
                self.assertIn("% Keep this comment.\n", result)
        with patch("proofreader.translation._llm", return_value="missing"):
            with self.assertRaises(TranslationError):
                translate(original, provider="llm", settings={"sourceFormat": "tex"})

    def test_traditional_providers_translate_raw_input_without_format_checks(self):
        original = "Here $x$\n% Keep this comment.\nNext."
        for provider, function in [("google_free", "_google_free"), ("baidu", "_baidu"), ("google_cloud", "_google_cloud")]:
            def fake(text, *args):
                self.assertEqual(text, original)
                self.assertNotIn("__KEEP_", text)
                return "仅有译文，未保留公式和注释"
            with self.subTest(provider=provider), patch("proofreader.translation." + function, side_effect=fake):
                self.assertEqual(translate(original, provider=provider, settings={"sourceFormat": "tex"}), "仅有译文，未保留公式和注释")

    def test_model_warning_keeps_the_current_translation(self):
        for provider, function in [("llm", "_llm"), ("ollama", "_ollama")]:
            with self.subTest(provider=provider), patch("proofreader.translation." + function, return_value="译文 __KEEP_0__"):
                with self.assertRaises(TranslationProtectionError) as caught:
                    translate("Here $x$ and $y$.", provider=provider)
                self.assertEqual(caught.exception.translation, "译文 $x$")
                self.assertNotIn("__KEEP_", str(caught.exception))

    def test_stream_warning_keeps_received_output_for_both_model_types(self):
        for provider, function in [("llm", "_stream_llm_chunks"), ("ollama", "_stream_request_chunks")]:
            with self.subTest(provider=provider), patch("proofreader.translation." + function, return_value=iter(["译文 ", "__KEEP_", "0__"])):
                output = stream_translate("Here $x$ and $y$.", provider=provider, settings={"model": "test-model"})
                with self.assertRaises(TranslationProtectionError) as caught:
                    list(output)
                self.assertEqual(caught.exception.translation, "译文 $x$")

    def test_permissive_restore_only_restores_available_content(self):
        protected = ProtectedText("Here $x$ and $y$.")
        self.assertEqual(protected.restore("译文 __KEEP_0__", validate=False), "译文 $x$")
        self.assertEqual(protected.restore("译文未保留标记", validate=False), "译文未保留标记")

    def test_stream_restores_char_by_char_for_json_and_plain_output(self):
        original = "Here $p<.001$\n% Keep comment.\nEnd."
        def chunks(text, *args, **kwargs):
            output = text.replace("Here", "这里")
            return iter(json.dumps({"translation": output}, ensure_ascii=False))
        with patch("proofreader.translation._stream_llm_chunks", side_effect=chunks):
            updates = list(stream_translate(original, settings={"sourceFormat": "tex"}))
        self.assertGreater(len(updates), 2)
        self.assertTrue(all("__KEEP_" not in value for value in updates))
        self.assertEqual(updates[-1], original.replace("Here", "这里"))

    def test_only_formulas_and_comments_need_no_model_call(self):
        original = "$p<.001$\n% Do not translate.\n"
        with patch("proofreader.translation._llm") as model:
            self.assertEqual(translate(original, provider="llm", settings={"sourceFormat": "tex"}), original)
            self.assertEqual(list(stream_translate(original, settings={"sourceFormat": "tex"})), [original])
            model.assert_not_called()


if __name__ == "__main__":
    unittest.main()
