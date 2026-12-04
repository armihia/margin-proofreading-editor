from __future__ import annotations

from http import HTTPStatus
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import json
import mimetypes
from pathlib import Path
import threading
import webbrowser
from urllib.parse import parse_qs, urlparse

from .models import Annotation
from .storage import delete_glossary_preset, load_annotations, load_glossaries, load_templates, save_annotations, save_glossary_preset, save_templates
from .storage import delete_glossary_library, load_glossary_library, plan_glossary_save, save_glossary_library
from .translation import FreeTranslationWait, TranslationError, TranslationProtectionError, ollama_models, stream_translate, translate
from .translation_prompts import DEFAULT_PROMPTS
from .selection_assistant import assist


ROOT = Path.cwd().resolve()
STATIC = Path(__file__).with_name("static")
ALLOWED_SUFFIXES = {".tex", ".txt", ".md"}


def translation_settings(payload: dict) -> dict:
    settings = dict(payload.get("settings")) if isinstance(payload.get("settings"), dict) else {}
    name = payload.get("glossaryPreset", "")
    if not isinstance(name, str):
        raise ValueError("术语表预设名称需要是文字")
    settings.pop("glossary", None)
    if name:
        presets = load_glossaries()
        if name not in presets:
            raise ValueError("所选术语表预设已不存在，请重新选择")
        settings["glossary"] = presets[name]
    return settings


def safe_document(relative: str) -> Path:
    candidate = (ROOT / relative).resolve()
    if candidate != ROOT and ROOT not in candidate.parents:
        raise ValueError("文件必须位于当前项目中")
    if candidate.suffix.lower() not in ALLOWED_SUFFIXES:
        raise ValueError("仅支持 .tex、.txt 和 .md 文件")
    return candidate


def document_list() -> list[dict]:
    items = []
    for path in ROOT.rglob("*"):
        if any(part.startswith(".") or part == "__pycache__" for part in path.relative_to(ROOT).parts):
            continue
        if path.is_file() and path.suffix.lower() in ALLOWED_SUFFIXES:
            items.append({"path": path.relative_to(ROOT).as_posix(), "name": path.name})
    return sorted(items, key=lambda item: item["path"].lower())


class Handler(BaseHTTPRequestHandler):
    server_version = "ProofreadingEditor/0.2"

    def log_message(self, format: str, *args) -> None:
        return

    def send_json(self, value, status: int = 200, *, retry_after: int | None = None) -> None:
        body = json.dumps(value, ensure_ascii=False).encode("utf-8")
        self.send_response(status)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(body)))
        if retry_after is not None:
            self.send_header("Retry-After", str(retry_after))
        self.end_headers()
        self.wfile.write(body)

    def read_json(self) -> dict:
        length = int(self.headers.get("Content-Length", "0"))
        return json.loads(self.rfile.read(length).decode("utf-8"))

    def do_GET(self) -> None:
        parsed = urlparse(self.path)
        try:
            if parsed.path == "/api/files":
                return self.send_json(document_list())
            if parsed.path == "/api/document":
                relative = parse_qs(parsed.query).get("path", [""])[0]
                path = safe_document(relative)
                content = path.read_text(encoding="utf-8")
                return self.send_json({
                    "path": relative,
                    "content": content,
                    "annotations": [a.to_dict() for a in load_annotations(path)],
                })
            if parsed.path == "/api/templates":
                return self.send_json(load_templates())
            if parsed.path == "/api/translation/prompts":
                return self.send_json({"profiles": DEFAULT_PROMPTS})
            if parsed.path == "/api/glossaries":
                return self.send_json(load_glossaries())
            if parsed.path == "/api/glossaries/library":
                return self.send_json(load_glossary_library())
            return self.serve_static(parsed.path)
        except (ValueError, OSError, json.JSONDecodeError) as exc:
            self.send_json({"error": str(exc)}, HTTPStatus.BAD_REQUEST)

    def do_POST(self) -> None:
        parsed = urlparse(self.path)
        try:
            payload = self.read_json()
            if parsed.path == "/api/assistant":
                return self.send_json(assist(payload))
            if parsed.path == "/api/document":
                path = safe_document(payload["path"])
                path.parent.mkdir(parents=True, exist_ok=True)
                path.write_text(str(payload.get("content", "")), encoding="utf-8")
                annotations = [Annotation.from_dict(a) for a in payload.get("annotations", [])]
                save_annotations(path, annotations)
                return self.send_json({"ok": True})
            if parsed.path == "/api/new":
                path = safe_document(payload["path"])
                if path.exists():
                    raise ValueError("文件已经存在")
                path.parent.mkdir(parents=True, exist_ok=True)
                path.write_text("", encoding="utf-8")
                return self.send_json({"ok": True, "path": path.relative_to(ROOT).as_posix()})
            if parsed.path == "/api/templates":
                templates = {str(k): str(v) for k, v in payload.items()}
                if not templates:
                    raise ValueError("至少保留一个 Prompt 模板")
                save_templates(templates)
                return self.send_json({"ok": True})
            if parsed.path == "/api/ollama/models":
                settings = payload.get("settings") if isinstance(payload.get("settings"), dict) else {}
                return self.send_json({"models": ollama_models(settings)})
            if parsed.path == "/api/glossaries":
                if payload.get("action") == "delete":
                    return self.send_json(delete_glossary_preset(str(payload.get("name", ""))))
                return self.send_json(save_glossary_preset(str(payload.get("name", "")), payload.get("entries", []), payload.get("previousName")))
            if parsed.path == "/api/glossaries/library":
                if not isinstance(payload, dict):
                    raise ValueError("术语预设请求需要是对象")
                action = payload.get("action", "save")
                if action == "plan":
                    return self.send_json(plan_glossary_save(payload))
                if action == "delete":
                    return self.send_json(delete_glossary_library(str(payload.get("name", ""))))
                if action == "save":
                    return self.send_json(save_glossary_library(payload))
                raise ValueError("未知的术语预设操作")
            if parsed.path == "/api/translate":
                result = translate(
                    str(payload.get("text", "")),
                    str(payload.get("target", "zh-CN")),
                    provider=str(payload.get("provider", "google_free")),
                    settings=translation_settings(payload),
                )
                return self.send_json({"translation": result})
            if parsed.path == "/api/translate/stream":
                return self.send_translation_stream(payload)
            self.send_json({"error": "Not found"}, HTTPStatus.NOT_FOUND)
        except (KeyError, ValueError, OSError, json.JSONDecodeError, TranslationError) as exc:
            error = {"error": str(exc)}
            if isinstance(exc, FreeTranslationWait):
                error.update(code=exc.code, retry_after=exc.retry_after, reason=exc.reason)
                return self.send_json(error, HTTPStatus.TOO_MANY_REQUESTS, retry_after=exc.retry_after)
            if isinstance(exc, TranslationProtectionError):
                error.update(code="translation_protection", translation=exc.translation)
            self.send_json(error, HTTPStatus.BAD_REQUEST)

    def send_translation_stream(self, payload: dict) -> None:
        settings = translation_settings(payload)
        self.send_response(HTTPStatus.OK)
        self.send_header("Content-Type", "application/x-ndjson; charset=utf-8")
        self.send_header("Cache-Control", "no-store")
        self.send_header("X-Content-Type-Options", "nosniff")
        self.end_headers()
        try:
            for translation in stream_translate(
                str(payload.get("text", "")),
                str(payload.get("target", "zh-CN")),
                settings,
                provider=str(payload.get("provider", "llm")),
            ):
                line = json.dumps({"type": "text", "text": translation}, ensure_ascii=False) + "\n"
                self.wfile.write(line.encode("utf-8"))
                self.wfile.flush()
            self.wfile.write(b'{"type":"done"}\n')
            self.wfile.flush()
        except TranslationError as exc:
            error = {"type": "error", "error": str(exc)}
            if isinstance(exc, TranslationProtectionError):
                error.update(code="translation_protection", translation=exc.translation)
            line = json.dumps(error, ensure_ascii=False) + "\n"
            self.wfile.write(line.encode("utf-8"))
            self.wfile.flush()
        except (BrokenPipeError, ConnectionResetError):
            pass

    def serve_static(self, request_path: str) -> None:
        relative = "index.html" if request_path in {"", "/"} else request_path.lstrip("/")
        path = (STATIC / relative).resolve()
        if STATIC.resolve() not in path.parents or not path.is_file():
            return self.send_json({"error": "Not found"}, HTTPStatus.NOT_FOUND)
        body = path.read_bytes()
        self.send_response(HTTPStatus.OK)
        self.send_header("Content-Type", mimetypes.guess_type(path.name)[0] or "application/octet-stream")
        self.send_header("Cache-Control", "no-store")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)


def run(host: str = "127.0.0.1", port: int = 8760, open_browser: bool = True) -> None:
    server = ThreadingHTTPServer((host, port), Handler)
    url = f"http://{host}:{port}"
    print(f"Proofreading Editor 已启动：{url}")
    print("按 Ctrl+C 关闭。")
    if open_browser:
        threading.Timer(0.5, lambda: webbrowser.open(url)).start()
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        pass
    finally:
        server.server_close()
