from __future__ import annotations

import hashlib
import html
import json
import math
import re
import secrets
import threading
import time
from collections import OrderedDict
from datetime import timezone
from email.utils import parsedate_to_datetime
from urllib.error import HTTPError, URLError
from urllib.parse import urlencode, urlsplit, urlunsplit
from urllib.request import Request, urlopen

from .translation_prompts import prompt_messages
from .translation_protection import ProtectedText
from .glossary import GlossaryText


class TranslationError(RuntimeError):
    pass


def _retry_after(value: str | None) -> float | None:
    if not value:
        return None
    try:
        seconds = float(value)
    except ValueError:
        try:
            date = parsedate_to_datetime(value)
            seconds = date.replace(tzinfo=date.tzinfo or timezone.utc).timestamp() - time.time()
        except (TypeError, ValueError, OverflowError):
            return None
    return max(0.0, seconds) if math.isfinite(seconds) else None


class TranslationHTTPError(TranslationError):
    def __init__(self, status: int, message: str | None = None, retry_after: float | None = None):
        super().__init__(f"翻译服务返回 HTTP {status}" + (f"：{message}" if message else ""))
        self.status = status
        self.retry_after = retry_after


class FreeTranslationWait(TranslationError):
    def __init__(self, seconds: float, reason: str):
        self.retry_after = max(1, math.ceil(seconds))
        self.reason = reason
        self.code = "translation_rate_limited" if reason == "upstream" else "translation_wait"
        super().__init__(f"免密翻译{'暂时限流' if reason in {'upstream', 'cooldown'} else '正在排队'}，请等待 {self.retry_after} 秒后继续")


class _GoogleFreeRequests:
    """同一进程共享节流和近期译文；等待交给可取消的前端，不积压后台请求。"""

    def __init__(self, clock=time.monotonic):
        self.clock = clock
        self.lock = threading.Lock()
        self.active = False
        self.interval = 2.0
        self.next_request = 0.0
        self.cooldown = 0.0
        self.failures = 0
        self.cache = OrderedDict()
        self.cache_size = 0

    def run(self, key: tuple[str, str, str], request) -> str:
        with self.lock:
            if key in self.cache:
                self.cache.move_to_end(key)
                return self.cache[key]
            now = self.clock()
            if self.active or now < self.next_request:
                reason = "cooldown" if now < self.cooldown else "queue" if self.active else "interval"
                raise FreeTranslationWait(max(self.next_request - now, 2 if self.active else 0), reason)
            self.active = True
            self.next_request = now + self.interval
        try:
            result = request()
        except TranslationHTTPError as exc:
            if exc.status != 429:
                raise
            with self.lock:
                delay = max(30 * 2 ** min(self.failures, 4), exc.retry_after or 0)
                self.failures += 1
                self.interval = min(30.0, self.interval * 2)
                self.cooldown = self.clock() + delay
                self.next_request = max(self.next_request, self.cooldown)
            raise FreeTranslationWait(delay, "upstream") from exc
        else:
            with self.lock:
                self.failures = 0
                size = len(key[2]) + len(result)
                if size <= 1_000_000:
                    self.cache[key] = result
                    self.cache_size += size
                    while len(self.cache) > 512 or self.cache_size > 1_000_000:
                        old_key, old_value = self.cache.popitem(last=False)
                        self.cache_size -= len(old_key[2]) + len(old_value)
            return result
        finally:
            with self.lock:
                self.active = False


_google_free_requests = _GoogleFreeRequests()


class TranslationProtectionError(TranslationError):
    """附带当前译文，供用户自行选择是否忽略格式保留问题。"""

    def __init__(self, translation: str):
        super().__init__("译文可能遗漏或改动了部分公式、代码或注释。可以重试，也可以忽略这一问题，使用当前译文。")
        self.translation = translation


def _read_json(request: Request, timeout: int = 20) -> dict | list:
    try:
        with urlopen(request, timeout=timeout) as response:
            raw = response.read(2_000_001)
        if len(raw) > 2_000_000:
            raise TranslationError("翻译服务返回内容过大")
        return json.loads(raw.decode("utf-8"))
    except HTTPError as exc:
        try:
            detail = exc.read(4096).decode("utf-8", errors="replace")
            parsed = json.loads(detail)
            message = (
                parsed.get("error", {}).get("message")
                if isinstance(parsed.get("error"), dict)
                else parsed.get("error") or parsed.get("error_msg") or parsed.get("message")
            )
        except Exception:
            message = None
        raise TranslationHTTPError(exc.code, message, _retry_after(exc.headers.get("Retry-After") if exc.headers else None)) from exc
    except (URLError, TimeoutError) as exc:
        raise TranslationError(f"无法连接翻译服务：{getattr(exc, 'reason', exc)}") from exc
    except json.JSONDecodeError as exc:
        raise TranslationError("翻译服务返回了无法识别的数据") from exc


def _google_free(text: str, target: str, source: str) -> str:
    return _google_free_requests.run((source, target, text), lambda: _google_free_request(text, target, source))


def _google_free_request(text: str, target: str, source: str) -> str:
    query = urlencode({"client": "gtx", "sl": source, "tl": target, "dt": "t", "q": text})
    request = Request(
        "https://translate.googleapis.com/translate_a/single?" + query,
        headers={"User-Agent": "Mozilla/5.0 ProofreadingEditor/0.3"},
    )
    data = _read_json(request)
    try:
        return "".join(part[0] for part in data[0] if part and part[0])
    except (TypeError, IndexError) as exc:
        raise TranslationError("免密翻译接口没有返回译文") from exc


def _baidu(text: str, target: str, source: str, settings: dict) -> str:
    app_id = str(settings.get("appId", "")).strip()
    secret_key = str(settings.get("secretKey", "")).strip()
    if not app_id or not secret_key:
        raise TranslationError("请先在翻译设置中填写百度 APP ID 和密钥")
    salt = secrets.token_hex(8)
    sign = hashlib.md5(f"{app_id}{text}{salt}{secret_key}".encode("utf-8")).hexdigest()
    target_code = "zh" if target.lower().startswith("zh") else target
    query = urlencode({"q": text, "from": source, "to": target_code, "appid": app_id, "salt": salt, "sign": sign})
    request = Request(
        "https://fanyi-api.baidu.com/api/trans/vip/translate?" + query,
        headers={"User-Agent": "ProofreadingEditor/0.3"},
    )
    data = _read_json(request)
    if isinstance(data, dict) and data.get("error_code"):
        raise TranslationError(f"百度翻译错误 {data['error_code']}：{data.get('error_msg', '未知错误')}")
    try:
        return "\n".join(item["dst"] for item in data["trans_result"])
    except (KeyError, TypeError) as exc:
        raise TranslationError("百度翻译没有返回译文") from exc


def _google_cloud(text: str, target: str, settings: dict) -> str:
    api_key = str(settings.get("apiKey", "")).strip()
    if not api_key:
        raise TranslationError("请先在翻译设置中填写 Google Cloud API Key")
    body = json.dumps({"q": text, "target": target, "format": "text"}, ensure_ascii=False).encode("utf-8")
    request = Request(
        "https://translation.googleapis.com/language/translate/v2?" + urlencode({"key": api_key}),
        data=body,
        headers={"Content-Type": "application/json; charset=utf-8", "User-Agent": "ProofreadingEditor/0.3"},
        method="POST",
    )
    data = _read_json(request)
    try:
        return html.unescape(data["data"]["translations"][0]["translatedText"])
    except (KeyError, IndexError, TypeError) as exc:
        raise TranslationError("Google Cloud 没有返回译文") from exc


def _chat_endpoint(value: str) -> str:
    endpoint = value.strip().rstrip("/")
    if not endpoint:
        raise TranslationError("请先填写 LLM 接口 URL")
    if endpoint.endswith("/chat/completions") or endpoint.endswith("/api/chat"):
        return endpoint
    if endpoint.endswith("/v1"):
        return endpoint + "/chat/completions"
    return endpoint + "/v1/chat/completions"


def _ollama_base_url(value: str) -> str:
    endpoint = (value.strip() or "http://localhost:11434").rstrip("/")
    try:
        parsed = urlsplit(endpoint)
        parsed.port
    except ValueError as exc:
        raise TranslationError("Ollama 地址或端口格式不正确") from exc
    if parsed.scheme not in {"http", "https"} or not parsed.hostname or parsed.query or parsed.fragment:
        raise TranslationError("Ollama 地址应为 http://localhost:11434 这样的 HTTP 地址")
    path = parsed.path.rstrip("/")
    for suffix in ("/v1/chat/completions", "/api/generate", "/api/chat", "/api/tags", "/v1"):
        if path.endswith(suffix):
            path = path[:-len(suffix)]
            break
    return urlunsplit((parsed.scheme, parsed.netloc, path, "", ""))


def ollama_models(settings: dict | None = None) -> list[str]:
    endpoint = _ollama_base_url(str((settings or {}).get("url", ""))) + "/api/tags"
    data = _read_json(Request(endpoint, headers={"Accept": "application/json"}), timeout=10)
    if not isinstance(data, dict) or not isinstance(data.get("models"), list):
        raise TranslationError("Ollama 没有返回可识别的模型列表")
    names = {item["name"] for item in data["models"] if isinstance(item, dict) and isinstance(item.get("name"), str)}
    return sorted(names, key=lambda name: ("translategemma" not in name.lower(), ":4b" not in name.lower(), name))


def _ollama_request(text: str, target: str, settings: dict, stream: bool) -> Request:
    endpoint = _ollama_base_url(str(settings.get("url", ""))) + "/api/chat"
    model = str(settings.get("model", "")).strip()
    if not model:
        raise TranslationError("请先在翻译设置中选择或填写 Ollama 模型名称")
    source_code = str(settings.get("sourceLanguage", "en"))
    profile = "translategemma" if "translategemma" in model.lower() else "ollama"
    try:
        messages = prompt_messages(profile, text, target, source_code, settings.get("prompt"), settings.get("glossary"))
    except ValueError as exc:
        raise TranslationError(str(exc)) from exc
    payload = {"model": model, "messages": messages, "stream": stream, "options": {"temperature": 0}}
    return Request(endpoint, data=json.dumps(payload, ensure_ascii=False).encode("utf-8"),
                   headers={"Content-Type": "application/json; charset=utf-8", "Accept": "application/x-ndjson" if stream else "application/json"}, method="POST")


def _ollama_visible_text(content: str) -> str:
    cleaned = re.sub(r"<think>[\s\S]*?</think>", "", content, flags=re.IGNORECASE)
    cleaned = re.split(r"<think>", cleaned, maxsplit=1, flags=re.IGNORECASE)[0]
    # 分块到达的思考标签也不应短暂出现在翻译框里。
    cleaned = re.sub(r"<(?:t(?:h(?:i(?:n(?:k)?)?)?)?)?$", "", cleaned, flags=re.IGNORECASE)
    return cleaned.strip()


def _ollama(text: str, target: str, settings: dict) -> str:
    data = _read_json(_ollama_request(text, target, settings, stream=False), timeout=180)
    if not isinstance(data, dict) or not isinstance(data.get("message"), dict):
        raise TranslationError("Ollama 没有返回 message.content")
    content = data["message"].get("content")
    if not isinstance(content, str) or not _ollama_visible_text(content):
        raise TranslationError("Ollama 模型没有返回译文，请选择翻译或对话模型")
    return _ollama_visible_text(content)


def _extract_llm_translation(content: str) -> str:
    cleaned = content.strip()
    candidates = [cleaned]
    fenced = re.search(r"```(?:json)?\s*([\s\S]*?)\s*```", cleaned, re.IGNORECASE)
    if fenced:
        candidates.insert(0, fenced.group(1).strip())
    for candidate in candidates:
        try:
            value = json.loads(candidate)
            if isinstance(value, dict) and isinstance(value.get("translation"), str):
                return value["translation"].strip()
        except json.JSONDecodeError:
            pass
    tagged = re.search(r"<translation>\s*([\s\S]*?)\s*</translation>", cleaned, re.IGNORECASE)
    if tagged:
        return tagged.group(1).strip()
    json_field = re.search(r'"translation"\s*:\s*("(?:\\.|[^"\\])*")', cleaned)
    if json_field:
        try:
            return json.loads(json_field.group(1)).strip()
        except json.JSONDecodeError:
            pass
    fallback = re.sub(r"^```\w*\s*|\s*```$", "", cleaned).strip()
    fallback = re.sub(r"^(?:译文|translation)\s*[:：]\s*", "", fallback, flags=re.IGNORECASE)
    if not fallback:
        raise TranslationError("LLM 没有返回可识别的译文")
    return fallback


def _llm_request(text: str, target: str, settings: dict, stream: bool) -> Request:
    endpoint = _chat_endpoint(str(settings.get("url", "")))
    model = str(settings.get("model", "")).strip()
    api_key = str(settings.get("apiKey", "")).strip()
    if not model:
        raise TranslationError("请先在翻译设置中指定 LLM 模型名称")
    try:
        profile = "translategemma" if "translategemma" in model.lower() else "llm"
        source_language = str(settings.get("sourceLanguage", "en" if profile == "translategemma" else "auto"))
        messages = prompt_messages(profile, text, target, source_language, settings.get("prompt"), settings.get("glossary"))
    except ValueError as exc:
        raise TranslationError(str(exc)) from exc
    payload = {
        "model": model,
        "messages": messages,
        "temperature": 0,
        "stream": stream,
    }
    headers = {
        "Content-Type": "application/json; charset=utf-8",
        "Accept": "text/event-stream" if stream else "application/json",
        "User-Agent": "ProofreadingEditor/0.3",
    }
    if api_key:
        headers["Authorization"] = f"Bearer {api_key}"
    return Request(
        endpoint,
        data=json.dumps(payload, ensure_ascii=False).encode("utf-8"),
        headers=headers,
        method="POST",
    )


def _llm(text: str, target: str, settings: dict) -> str:
    data = _read_json(_llm_request(text, target, settings, stream=False), timeout=90)
    try:
        content = data["choices"][0]["message"]["content"]
    except (KeyError, IndexError, TypeError):
        try:
            content = data["message"]["content"]
        except (KeyError, TypeError) as exc:
            raise TranslationError("LLM 接口返回格式中没有 message.content") from exc
    if isinstance(content, list):
        content = "".join(str(item.get("text", "")) for item in content if isinstance(item, dict))
    return _extract_llm_translation(str(content))


def _stream_request_chunks(request: Request, label: str = "LLM", timeout: int = 90):
    try:
        with urlopen(request, timeout=timeout) as response:
            for raw_line in response:
                line = raw_line.decode("utf-8", errors="replace").strip()
                if not line:
                    continue
                if line.startswith("data:"):
                    line = line[5:].strip()
                if line == "[DONE]":
                    break
                try:
                    event = json.loads(line)
                except json.JSONDecodeError:
                    continue
                if not isinstance(event, dict):
                    continue
                if event.get("error"):
                    detail = event["error"].get("message", "未知错误") if isinstance(event["error"], dict) else str(event["error"])
                    raise TranslationError(f"{label} 返回错误：{detail}")
                content = ""
                try:
                    content = event["choices"][0].get("delta", {}).get("content", "")
                except (KeyError, IndexError, TypeError):
                    pass
                if not content and isinstance(event.get("message"), dict):
                    content = event["message"].get("content", "")
                if not content and isinstance(event.get("response"), str):
                    content = event["response"]
                if isinstance(content, list):
                    content = "".join(str(item.get("text", "")) for item in content if isinstance(item, dict))
                if content:
                    yield str(content)
    except HTTPError as exc:
        try:
            detail = json.loads(exc.read(4096).decode("utf-8")).get("error", "")
            if isinstance(detail, dict):
                detail = detail.get("message", "")
        except (ValueError, UnicodeDecodeError, AttributeError):
            detail = ""
        raise TranslationError(f"{label} 接口返回 HTTP {exc.code}" + (f"：{detail}" if detail else "")) from exc
    except (URLError, TimeoutError) as exc:
        raise TranslationError(f"无法连接 {label}：{getattr(exc, 'reason', exc)}") from exc


def _stream_llm_chunks(text: str, target: str, settings: dict):
    yield from _stream_request_chunks(_llm_request(text, target, settings, stream=True))


def _decode_partial_json_string(fragment: str) -> str:
    result: list[str] = []
    index = 0
    escapes = {"n": "\n", "r": "\r", "t": "\t", '"': '"', "\\": "\\", "/": "/", "b": "\b", "f": "\f"}
    while index < len(fragment):
        char = fragment[index]
        if char == '"':
            break
        if char != "\\":
            result.append(char)
            index += 1
            continue
        if index + 1 >= len(fragment):
            break
        escaped = fragment[index + 1]
        if escaped == "u":
            code = fragment[index + 2:index + 6]
            if len(code) < 4 or not re.fullmatch(r"[0-9a-fA-F]{4}", code):
                break
            result.append(chr(int(code, 16)))
            index += 6
        else:
            result.append(escapes.get(escaped, escaped))
            index += 2
    return "".join(result)


def _partial_llm_translation(content: str) -> str:
    cleaned = re.sub(r"<think>[\s\S]*?</think>", "", content, flags=re.IGNORECASE).strip()
    if re.search(r"<think>", cleaned, re.IGNORECASE) and not re.search(r"</think>", cleaned, re.IGNORECASE):
        return ""
    tagged = re.search(r"<translation>\s*([\s\S]*)", cleaned, re.IGNORECASE)
    if tagged:
        return re.split(r"</translation>", tagged.group(1), flags=re.IGNORECASE)[0].strip()
    field = re.search(r'"translation"\s*:\s*"([\s\S]*)', cleaned)
    if field:
        return _decode_partial_json_string(field.group(1))
    if cleaned.startswith("{") or cleaned.startswith("```") or cleaned.startswith("<trans"):
        return ""
    return re.sub(r"^(?:译文|translation)\s*[:：]\s*", "", cleaned, flags=re.IGNORECASE)


def stream_translate(text: str, target: str = "zh-CN", settings: dict | None = None, provider: str = "llm"):
    """上游每到达一个内容片段，就返回当时可见的完整译文。"""
    if not text.strip():
        return
    settings = settings or {}
    glossary = GlossaryText(text, settings.get("glossary") or [], str(settings.get("sourceFormat", "auto")))
    settings = {**settings, "glossary": glossary.used_entries}
    protected = ProtectedText(text, str(settings.get("sourceFormat", "auto")))
    if not protected.has_prose():
        yield text
        return
    raw = ""
    last_visible = ""
    if provider == "ollama":
        chunks = _stream_request_chunks(_ollama_request(protected.text, target, settings, stream=True), "Ollama", timeout=180)
    elif provider == "llm":
        chunks = _stream_llm_chunks(protected.text, target, settings)
    else:
        raise TranslationError("该翻译引擎不支持流式输出")
    for chunk in chunks:
        raw += chunk
        visible = _ollama_visible_text(raw) if provider == "ollama" else _partial_llm_translation(raw)
        visible = protected.restore(visible, final=False)
        if visible != last_visible:
            last_visible = visible
            yield visible
    if not raw:
        raise TranslationError("翻译模型的流式接口没有返回内容")
    final = _ollama_visible_text(raw) if provider == "ollama" else _extract_llm_translation(raw)
    if not final:
        raise TranslationError("翻译模型没有返回可显示的译文")
    try:
        final = protected.restore(final)
    except ValueError as exc:
        raise TranslationProtectionError(protected.restore(final, validate=False)) from exc
    if final != last_visible:
        yield final


def translate(
    text: str,
    target: str = "zh-CN",
    source: str = "auto",
    provider: str = "google_free",
    settings: dict | None = None,
) -> str:
    if not text.strip():
        return ""
    settings = settings or {}
    glossary = GlossaryText(text, settings.get("glossary") or [], str(settings.get("sourceFormat", "auto")))
    # 专用接口只处理启用的术语，不校验公式、代码或注释的保留情况。
    conventional = {
        "google_free": lambda value: _google_free(value, target, source),
        "baidu": lambda value: _baidu(value, target, source, settings),
        "google_cloud": lambda value: _google_cloud(value, target, settings),
    }
    if provider in conventional:
        return glossary.translate(conventional[provider])
    if provider not in {"llm", "ollama"}:
        raise TranslationError("未知的翻译引擎")
    settings = {**settings, "glossary": glossary.used_entries}
    protected = ProtectedText(text, str(settings.get("sourceFormat", "auto")))
    if not protected.has_prose():
        return text
    providers = {
        "llm": lambda: _llm(protected.text, target, settings),
        "ollama": lambda: _ollama(protected.text, target, settings),
    }
    result = providers[provider]()
    try:
        return protected.restore(result)
    except ValueError as exc:
        raise TranslationProtectionError(protected.restore(result, validate=False)) from exc
