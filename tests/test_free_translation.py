import io
import json
import threading
import unittest
from email.utils import formatdate
from http.server import ThreadingHTTPServer
from unittest.mock import Mock, patch
from urllib.error import HTTPError
from urllib.request import Request, urlopen

from proofreader import translation as T
from proofreader.server import Handler


class Clock:
    def __init__(self):
        self.now = 100.0

    def __call__(self):
        return self.now

    def advance(self, seconds):
        self.now += seconds


class FreeTranslationTests(unittest.TestCase):
    def setUp(self):
        self.clock = Clock()
        self.gate = T._GoogleFreeRequests(self.clock)

    def key(self, text, target="zh-CN", source="auto"):
        return source, target, text

    def test_global_two_second_spacing(self):
        engine = Mock(return_value="译文")
        self.assertEqual(self.gate.run(self.key("One"), engine), "译文")
        with self.assertRaises(T.FreeTranslationWait) as caught:
            self.gate.run(self.key("Two"), engine)
        self.assertEqual(caught.exception.reason, "interval")
        self.assertEqual(caught.exception.retry_after, 2)
        self.clock.advance(1.5)
        with self.assertRaises(T.FreeTranslationWait) as caught:
            self.gate.run(self.key("Two"), engine)
        self.assertEqual(caught.exception.retry_after, 1)
        self.clock.advance(0.5)
        self.gate.run(self.key("Two"), engine)
        self.assertEqual(engine.call_count, 2)

    def test_cache_is_shared_and_bypasses_wait_but_not_language_key(self):
        engine = Mock(return_value="译文")
        self.gate.run(self.key("Same"), engine)
        self.assertEqual(self.gate.run(self.key("Same"), engine), "译文")
        for key in [self.key("Same", target="ja"), self.key("Same", source="en")]:
            with self.assertRaises(T.FreeTranslationWait):
                self.gate.run(key, engine)
        self.assertEqual(engine.call_count, 1)

    def test_inflight_requests_do_not_accumulate_or_send_duplicates(self):
        entered, release = threading.Event(), threading.Event()
        results = []

        def engine():
            entered.set()
            release.wait(3)
            return "共用译文"

        worker = threading.Thread(target=lambda: results.append(self.gate.run(self.key("Same"), engine)))
        worker.start()
        try:
            self.assertTrue(entered.wait(2))
            for text in ["Same", "Other"]:
                with self.assertRaises(T.FreeTranslationWait) as caught:
                    self.gate.run(self.key(text), lambda: self.fail("不应并发请求上游"))
                self.assertEqual(caught.exception.reason, "queue")
            self.assertFalse(release.is_set())
        finally:
            release.set()
            worker.join(3)
        self.assertEqual(results, ["共用译文"])
        self.assertEqual(self.gate.run(self.key("Same"), lambda: self.fail("应复用完成结果")), "共用译文")

    def test_429_backoff_is_global_and_slows_future_requests(self):
        engine = Mock(side_effect=T.TranslationHTTPError(429))
        for delay, interval in [(30, 4), (60, 8), (120, 16)]:
            with self.assertRaises(T.FreeTranslationWait) as caught:
                self.gate.run(self.key("Rate limited"), engine)
            self.assertEqual(caught.exception.code, "translation_rate_limited")
            self.assertEqual(caught.exception.retry_after, delay)
            self.assertEqual(self.gate.interval, interval)
            calls = engine.call_count
            with self.assertRaises(T.FreeTranslationWait) as blocked:
                self.gate.run(self.key("Another page"), engine)
            self.assertEqual(blocked.exception.reason, "cooldown")
            self.assertEqual(engine.call_count, calls)
            self.clock.advance(delay)
        self.gate.run(self.key("Recovered"), lambda: "成功")
        self.assertEqual(self.gate.failures, 0)
        self.assertEqual(self.gate.interval, 16)

    def test_retry_after_is_not_shortened_and_cache_survives_cooldown(self):
        self.gate.run(self.key("Cached"), lambda: "保留")
        self.clock.advance(2)
        with self.assertRaises(T.FreeTranslationWait) as caught:
            self.gate.run(self.key("New"), Mock(side_effect=T.TranslationHTTPError(429, retry_after=600)))
        self.assertEqual(caught.exception.retry_after, 600)
        self.assertEqual(self.gate.run(self.key("Cached"), lambda: self.fail("不应请求")), "保留")
        self.clock.advance(599)
        with self.assertRaises(T.FreeTranslationWait):
            self.gate.run(self.key("New"), lambda: self.fail("不能提前请求"))

    def test_non_429_errors_release_slot_and_are_not_retried_or_cached(self):
        for error in [T.TranslationHTTPError(500), T.TranslationError("数据损坏")]:
            with self.assertRaises(type(error)):
                self.gate.run(self.key("Bad"), Mock(side_effect=error))
            self.assertFalse(self.gate.active)
            self.assertEqual(self.gate.failures, 0)
            self.assertNotIn(self.key("Bad"), self.gate.cache)
            self.clock.advance(2)
        self.assertEqual(self.gate.run(self.key("Bad"), lambda: "恢复"), "恢复")

    def test_lru_cache_has_entry_and_text_size_limits(self):
        for index in range(513):
            self.gate.run(self.key(str(index)), lambda: "译文")
            self.clock.advance(2)
        self.assertEqual(len(self.gate.cache), 512)
        self.assertNotIn(self.key("0"), self.gate.cache)
        huge = "x" * 1_000_001
        self.gate.run(self.key("Huge"), lambda: huge)
        self.assertNotIn(self.key("Huge"), self.gate.cache)
        self.assertLessEqual(self.gate.cache_size, 1_000_000)

    def test_retry_after_supports_seconds_and_http_date(self):
        self.assertEqual(T._retry_after("45"), 45)
        self.assertEqual(T._retry_after("-1"), 0)
        for value in [None, "invalid", "NaN", "inf"]:
            self.assertIsNone(T._retry_after(value))
        with patch.object(T.time, "time", return_value=1_700_000_000):
            self.assertEqual(T._retry_after(formatdate(1_700_000_090, usegmt=True)), 90)
            self.assertEqual(T._retry_after(formatdate(1_699_999_990, usegmt=True)), 0)

    def test_http_error_keeps_status_and_retry_header(self):
        failure = HTTPError("https://example.invalid", 429, "Too Many Requests", {"Retry-After": "75"}, io.BytesIO(b'{"error":"too fast"}'))
        with patch.object(T, "urlopen", side_effect=failure):
            with self.assertRaises(T.TranslationHTTPError) as caught:
                T._read_json(Request("https://example.invalid"))
        self.assertEqual(caught.exception.status, 429)
        self.assertEqual(caught.exception.retry_after, 75)
        self.assertIn("HTTP 429", str(caught.exception))

    def test_glossary_fallback_progress_reuses_earlier_fragments(self):
        calls = []

        def engine(text, target, source):
            calls.append(text)
            return "标记被改动" if "__TERM_" in text else "译：" + text

        settings = {"sourceFormat": "txt", "glossary": [{"source": "agent", "target": "智能体"}]}
        with patch.object(T, "_google_free_requests", self.gate), patch.object(T, "_google_free_request", side_effect=engine):
            for _ in range(2):
                with self.assertRaises(T.FreeTranslationWait):
                    T.translate("An agent uses memory.", settings=settings)
                self.clock.advance(2)
            translated = T.translate("An agent uses memory.", settings=settings)
            self.assertIn("智能体", translated)
            settings["glossary"][0]["target"] = "代理"
            self.assertIn("代理", T.translate("An agent uses memory.", settings=settings))
        self.assertEqual(len(calls), 3)

    def test_other_providers_do_not_use_free_translation_limiter(self):
        with patch.object(T._google_free_requests, "run", side_effect=AssertionError("不应限速其他引擎")), patch.object(T, "_baidu", return_value="中文") as engine:
            self.assertEqual(T.translate("Text", provider="baidu"), "中文")
            self.assertEqual(T.translate("Text", provider="baidu"), "中文")
            self.assertEqual(engine.call_count, 2)


class FreeTranslationHTTPTests(unittest.TestCase):
    def test_json_wait_protocol_cache_and_upstream_cooldown(self):
        clock, calls = Clock(), []
        gate = T._GoogleFreeRequests(clock)
        server = ThreadingHTTPServer(("127.0.0.1", 0), Handler)
        worker = threading.Thread(target=server.serve_forever, daemon=True)
        worker.start()

        def engine(text, target, source):
            calls.append(text)
            if text == "Limited":
                raise T.TranslationHTTPError(429, retry_after=90)
            return "译文：" + text

        def request(text):
            payload = json.dumps({"text": text, "provider": "google_free"}).encode()
            req = Request(f"http://127.0.0.1:{server.server_port}/api/translate", data=payload, headers={"Content-Type": "application/json"})
            try:
                with urlopen(req, timeout=5) as response:
                    return response.status, json.load(response), response.headers
            except HTTPError as error:
                return error.code, json.load(error), error.headers

        try:
            with patch.object(T, "_google_free_requests", gate), patch.object(T, "_google_free_request", side_effect=engine):
                self.assertEqual(request("Same")[0], 200)
                self.assertEqual(request("Same")[0], 200)
                status, data, headers = request("Other")
                self.assertEqual(status, 429)
                self.assertEqual(data["code"], "translation_wait")
                self.assertEqual(headers["Retry-After"], "2")
                self.assertEqual(calls, ["Same"])
                clock.advance(2)
                status, data, headers = request("Limited")
                self.assertEqual(status, 429)
                self.assertEqual(data["code"], "translation_rate_limited")
                self.assertEqual(headers["Retry-After"], "90")
                self.assertEqual(request("Another page")[1]["reason"], "cooldown")
                self.assertEqual(request("Same")[0], 200)
                self.assertEqual(calls, ["Same", "Limited"])
        finally:
            server.shutdown()
            server.server_close()
            worker.join()


if __name__ == "__main__":
    unittest.main()
