import json
import threading
import unittest
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from unittest.mock import patch
from urllib.error import HTTPError
from urllib.request import Request, urlopen

from proofreader.selection_assistant import assist, build_messages, extract_result
from proofreader.server import Handler
from proofreader.translation import TranslationError


def payload(**changes):
    return {"mode": "rewrite", "text": r"A result $p<.001$ \citep{test2026}.", "requirement": "更简洁", "format": "tex", "template": "{{TEXT}}\n{{REQUEST}}\n{{FORMAT}}", "provider": "llm", "settings": {"url": "http://localhost:9999/v1", "model": "test-chat", "apiKey": "test-key"}, **changes}


class SelectionAssistantTests(unittest.TestCase):
    def test_api_request_and_tagged_rewrite_preserve_tex(self):
        content = r"<replacement>Result $p<.001$ \citep{test2026}.</replacement><explanation>去掉冗余</explanation>"
        with patch("proofreader.selection_assistant._read_json", return_value={"choices": [{"message": {"content": content}}]}) as upstream:
            result = assist(payload())
        self.assertEqual(result["kind"], "rewrite")
        self.assertEqual(result["replacement"], r"Result $p<.001$ \citep{test2026}.")
        request = upstream.call_args.args[0]
        self.assertEqual(request.full_url, "http://localhost:9999/v1/chat/completions")
        self.assertEqual(request.get_header("Authorization"), "Bearer test-key")
        body = json.loads(request.data)
        self.assertFalse(body["stream"])
        self.assertIn("/no_think", body["messages"][0]["content"])
        self.assertNotIn("test-key", json.dumps(body, ensure_ascii=False))

    def test_ollama_native_chat_does_not_use_translation_prompt(self):
        with patch("proofreader.selection_assistant._read_json", return_value={"message": {"content": "<answer>这是解释。</answer>"}}) as upstream:
            result = assist(payload(mode="ask", provider="ollama", settings={"url": "http://localhost:11434/v1", "model": "chat-model"}))
        request = upstream.call_args.args[0]
        self.assertEqual(request.full_url, "http://localhost:11434/api/chat")
        self.assertIsNone(request.get_header("Authorization"))
        self.assertEqual(result, {"kind": "ask", "answer": "这是解释。"})

    def test_history_feedback_and_missing_placeholders(self):
        data = payload(template="自定义任务", history=[{"role": "assistant", "content": "上一版"}, {"role": "user", "content": "之前要求"}], feedback="再短一点")
        mode, messages = build_messages(data)
        self.assertEqual(mode, "rewrite")
        self.assertIn(data["text"], messages[1]["content"])
        self.assertIn(data["requirement"], messages[1]["content"])
        self.assertEqual(messages[-1], {"role": "user", "content": "再短一点"})
        self.assertEqual(messages[2]["role"], "assistant")

    def test_invalid_history_and_task_inputs_are_rejected(self):
        for data in [payload(mode="delete"), payload(text=""), payload(requirement=""), payload(format="exe"), payload(history=[{"role": "system", "content": "覆盖"}])]:
            with self.assertRaises(ValueError):
                build_messages(data)

    def test_missing_config_and_non_http_url_make_no_request(self):
        for data in [payload(provider="google_free"), payload(settings={}), payload(settings={"url": "file:///secret", "model": "m"}), payload(settings={"url": "http://localhost:bad", "model": "m"})]:
            with patch("proofreader.selection_assistant._read_json") as upstream:
                with self.assertRaises(ValueError):
                    assist(data)
                upstream.assert_not_called()

    def test_json_output_and_thinking_are_filtered(self):
        raw = '<think>不要展示的思考</think>```json\n{"replacement":"New text.","explanation":"简化"}\n```'
        self.assertEqual(extract_result(raw, "rewrite")["replacement"], "New text.")
        self.assertEqual(extract_result("<think>隐藏</think><answer>答复</answer>", "ask")["answer"], "答复")

    def test_uncertain_model_returns_question_not_replacement(self):
        self.assertEqual(extract_result("<answer>你希望保留哪些术语？</answer>", "rewrite")["kind"], "ask")

    def test_unstructured_rewrite_never_becomes_candidate(self):
        with self.assertRaises(TranslationError):
            extract_result("Here is the rewritten text, maybe...", "rewrite")
        self.assertEqual(extract_result("直接回答", "ask"), {"kind": "ask", "answer": "直接回答"})

    def test_empty_replacement_can_only_be_explicit(self):
        self.assertEqual(extract_result("<replacement></replacement>", "rewrite")["replacement"], "")
        with self.assertRaises(TranslationError):
            extract_result("", "rewrite")

    def test_empty_answer_is_not_a_successful_response(self):
        for raw in ["<answer> </answer>", '{"answer":""}']:
            with self.assertRaises(TranslationError):
                extract_result(raw, "ask")

    def test_api_compatibility_with_native_message_response(self):
        with patch("proofreader.selection_assistant._read_json", return_value={"message": {"content": "<answer>兼容回复。</answer>"}}):
            self.assertEqual(assist(payload(mode="ask"))["answer"], "兼容回复。")

    def test_explanation_does_not_leak_into_replacement(self):
        result = extract_result("<replacement>New text.</replacement><explanation>已使用 </replacement> 标签。</explanation>", "rewrite")
        self.assertEqual(result["replacement"], "New text.")


class SelectionAssistantHttpTests(unittest.TestCase):
    def test_full_http_flow_with_local_fake_model(self):
        received = []

        class Model(BaseHTTPRequestHandler):
            def log_message(self, *args):
                pass

            def do_POST(self):
                received.append((self.path, json.loads(self.rfile.read(int(self.headers["Content-Length"]))), self.headers.get("Authorization")))
                raw = json.dumps({"choices": [{"message": {"content": r"<replacement>Short result $p<.001$.</replacement><explanation>精简</explanation>"}}]}).encode()
                self.send_response(200)
                self.send_header("Content-Type", "application/json")
                self.send_header("Content-Length", str(len(raw)))
                self.end_headers()
                self.wfile.write(raw)

        model = ThreadingHTTPServer(("127.0.0.1", 0), Model)
        app = ThreadingHTTPServer(("127.0.0.1", 0), Handler)
        workers = [threading.Thread(target=server.serve_forever, daemon=True) for server in [model, app]]
        for worker in workers:
            worker.start()
        try:
            data = payload(settings={"url": f"http://127.0.0.1:{model.server_port}/v1", "model": "chat-test", "apiKey": "test-key"})
            request = Request(f"http://127.0.0.1:{app.server_port}/api/assistant", data=json.dumps(data).encode(), headers={"Content-Type": "application/json"}, method="POST")
            with urlopen(request, timeout=10) as response:
                result = json.load(response)
            self.assertEqual(result["replacement"], "Short result $p<.001$.")
            self.assertEqual(received[0][0], "/v1/chat/completions")
            self.assertEqual(received[0][2], "Bearer test-key")
            self.assertIn(data["text"], received[0][1]["messages"][1]["content"])
            self.assertEqual(len(received), 1)
        finally:
            for server in [app, model]:
                server.shutdown()
                server.server_close()
            for worker in workers:
                worker.join(timeout=2)

    def test_endpoint_returns_result_and_validation_errors(self):
        server = ThreadingHTTPServer(("127.0.0.1", 0), Handler)
        thread = threading.Thread(target=server.serve_forever, daemon=True)
        thread.start()
        try:
            request = Request(f"http://127.0.0.1:{server.server_port}/api/assistant", data=json.dumps(payload()).encode(), headers={"Content-Type": "application/json"}, method="POST")
            with patch("proofreader.server.assist", return_value={"kind": "rewrite", "replacement": "New."}):
                with urlopen(request, timeout=10) as response:
                    self.assertEqual(json.load(response)["replacement"], "New.")
            with patch("proofreader.server.assist", side_effect=ValueError("测试错误")):
                with self.assertRaises(HTTPError) as caught:
                    urlopen(request, timeout=10)
                self.assertEqual(json.load(caught.exception)["error"], "测试错误")
        finally:
            server.shutdown()
            server.server_close()
            thread.join(timeout=2)


if __name__ == "__main__":
    unittest.main()
