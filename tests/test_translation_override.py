import json
import threading
import unittest
from http.server import ThreadingHTTPServer
from unittest.mock import patch
from urllib.error import HTTPError
from urllib.request import Request, urlopen

from proofreader.server import Handler
from proofreader.translation import TranslationError, TranslationProtectionError


class TranslationOverrideTests(unittest.TestCase):
    def setUp(self):
        self.server = ThreadingHTTPServer(("127.0.0.1", 0), Handler)
        self.worker = threading.Thread(target=self.server.serve_forever, daemon=True)
        self.worker.start()

    def tearDown(self):
        self.server.shutdown()
        self.server.server_close()
        self.worker.join()

    def request(self, path):
        return Request(f"http://127.0.0.1:{self.server.server_port}{path}", data=b'{"text":"Source $x$","provider":"llm"}', headers={"Content-Type": "application/json"}, method="POST")

    def test_json_error_contains_recoverable_translation(self):
        with patch("proofreader.server.translate", side_effect=TranslationProtectionError("当前译文 $x$")):
            with self.assertRaises(HTTPError) as caught:
                urlopen(self.request("/api/translate"), timeout=10)
            data = json.load(caught.exception)
            self.assertEqual(data["code"], "translation_protection")
            self.assertEqual(data["translation"], "当前译文 $x$")

    def test_stream_error_contains_full_current_translation(self):
        def model(*args, **kwargs):
            yield "部分译文"
            raise TranslationProtectionError("完整译文 $x$")
        with patch("proofreader.server.stream_translate", side_effect=model):
            with urlopen(self.request("/api/translate/stream"), timeout=10) as response:
                events = [json.loads(line) for line in response]
        self.assertEqual(events[0], {"type": "text", "text": "部分译文"})
        self.assertEqual(events[-1]["type"], "error")
        self.assertEqual(events[-1]["code"], "translation_protection")
        self.assertEqual(events[-1]["translation"], "完整译文 $x$")

    def test_connection_errors_cannot_be_ignored_as_format_warnings(self):
        with patch("proofreader.server.translate", side_effect=TranslationError("无法连接翻译服务")):
            with self.assertRaises(HTTPError) as caught:
                urlopen(self.request("/api/translate"), timeout=10)
            data = json.load(caught.exception)
        self.assertNotIn("code", data)
        self.assertNotIn("translation", data)


if __name__ == "__main__":
    unittest.main()
