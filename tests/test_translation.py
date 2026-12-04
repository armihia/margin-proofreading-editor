import io
import json
import threading
import unittest
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from unittest.mock import patch

from proofreader.translation import TranslationError, _ollama_request, ollama_models, stream_translate, translate


class OllamaTests(unittest.TestCase):
    def test_native_request_and_translation_template(self):
        request = _ollama_request("Memory matters.", "zh-CN", {"url": "http://localhost:11434/v1", "model": "translategemma:4b"}, True)
        payload = json.loads(request.data)
        self.assertEqual(request.full_url, "http://localhost:11434/api/chat")
        self.assertTrue(payload["stream"])
        self.assertEqual(payload["options"]["temperature"], 0)
        self.assertEqual(len(payload["messages"]), 1)
        self.assertIn("Chinese (Simplified) (zh-Hans)", payload["messages"][0]["content"])
        self.assertTrue(payload["messages"][0]["content"].endswith("\n\n\nMemory matters."))
        self.assertNotIn("format", payload)
        self.assertNotIn("Authorization", request.headers)

    def test_models_and_nonstream(self):
        response = io.BytesIO(json.dumps({"models": [{"name": "qwen3:4b"}, {"name": "translategemma:4b"}]}).encode())
        with patch("proofreader.translation.urlopen", return_value=response):
            self.assertEqual(ollama_models()[0], "translategemma:4b")
        response = io.BytesIO(json.dumps({"message": {"content": "记忆很重要。"}}).encode())
        with patch("proofreader.translation.urlopen", return_value=response):
            self.assertEqual(translate("Memory matters.", provider="ollama", settings={"model": "translategemma:4b"}), "记忆很重要。")

    def test_error_string_and_thinking_filter(self):
        response = io.BytesIO(b'{"error":"model not found"}\n')
        with patch("proofreader.translation.urlopen", return_value=response):
            with self.assertRaisesRegex(TranslationError, "model not found"):
                list(stream_translate("Hello", settings={"model": "missing"}, provider="ollama"))
        events = [{"message": {"content": "<thi"}}, {"message": {"content": "nk>reason"}}, {"message": {"content": "</think>译"}}, {"message": {"content": "文"}, "done": True}]
        response = io.BytesIO(b"".join(json.dumps(event, ensure_ascii=False).encode() + b"\n" for event in events))
        with patch("proofreader.translation.urlopen", return_value=response):
            self.assertEqual(list(stream_translate("Hello", settings={"model": "qwen3"}, provider="ollama")), ["译", "译文"])

    def test_real_http_chunk_is_visible_before_completion(self):
        release = threading.Event()

        class Stub(BaseHTTPRequestHandler):
            def log_message(self, *args):
                pass

            def do_POST(self):
                self.rfile.read(int(self.headers["Content-Length"]))
                self.send_response(200)
                self.send_header("Content-Type", "application/x-ndjson")
                self.end_headers()
                self.wfile.write(json.dumps({"message": {"content": "第一段"}}).encode() + b"\n")
                self.wfile.flush()
                release.wait(4)
                self.wfile.write(json.dumps({"message": {"content": "第二段"}, "done": True}).encode() + b"\n")
                self.wfile.flush()

        server = ThreadingHTTPServer(("127.0.0.1", 0), Stub)
        worker = threading.Thread(target=server.serve_forever, daemon=True)
        worker.start()
        try:
            generator = stream_translate("Hello", settings={"url": f"http://127.0.0.1:{server.server_port}", "model": "translategemma:4b"}, provider="ollama")
            self.assertEqual(next(generator), "第一段")
            self.assertFalse(release.is_set())
            release.set()
            self.assertEqual(list(generator), ["第一段第二段"])
        finally:
            release.set()
            server.shutdown()
            server.server_close()
            worker.join()


if __name__ == "__main__":
    unittest.main()
