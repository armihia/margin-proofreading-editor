from __future__ import annotations

import json
import os
import tempfile
from pathlib import Path
from typing import Iterable
from threading import RLock

from .models import Annotation
from .glossary import normalize_entries
from .glossary_library import commit_save, decode_library, encode_library, natural_key, plain_library, prepare_save, remove_preset


# Keep application data beside the project so the whole workspace is portable.
APP_DIR = Path.cwd() / ".proofreading_editor"
TEMPLATES_FILE = APP_DIR / "templates.json"
GLOSSARIES_FILE = APP_DIR / "glossaries.json"
_glossary_lock = RLock()

DEFAULT_TEMPLATES = {
    "按批注修改论文": (
        "你是一位严谨的英文学术论文编辑。请根据正文中的中文批注修改英文，保持 LaTeX "
        "命令不变，不要虚构事实。只输出修改后的正文。\n\n{{ANNOTATED_TEXT}}"
    ),
    "分析批注并给出建议": (
        "请逐条理解以下批注，解释修改理由，并给出一版简洁、自然的学术英语。\n\n"
        "正文：\n{{PLAIN_TEXT}}\n\n批注：\n{{COMMENTS}}"
    ),
}


def annotation_path(document: Path) -> Path:
    return document.with_name(document.name + ".annotations.json")


def load_annotations(document: Path) -> list[Annotation]:
    path = annotation_path(document)
    if not path.exists():
        return []
    raw = json.loads(path.read_text(encoding="utf-8"))
    return [Annotation.from_dict(item) for item in raw.get("annotations", [])]


def save_annotations(document: Path, annotations: Iterable[Annotation]) -> None:
    path = annotation_path(document)
    payload = {"version": 1, "annotations": [a.to_dict() for a in annotations]}
    path.write_text(json.dumps(payload, ensure_ascii=False, indent=2), encoding="utf-8")


def load_templates() -> dict[str, str]:
    APP_DIR.mkdir(parents=True, exist_ok=True)
    if not TEMPLATES_FILE.exists():
        save_templates(DEFAULT_TEMPLATES)
        return dict(DEFAULT_TEMPLATES)
    try:
        value = json.loads(TEMPLATES_FILE.read_text(encoding="utf-8"))
        return {str(k): str(v) for k, v in value.items()} or dict(DEFAULT_TEMPLATES)
    except (json.JSONDecodeError, OSError):
        return dict(DEFAULT_TEMPLATES)


def save_templates(templates: dict[str, str]) -> None:
    APP_DIR.mkdir(parents=True, exist_ok=True)
    TEMPLATES_FILE.write_text(
        json.dumps(templates, ensure_ascii=False, indent=2), encoding="utf-8"
    )


def load_glossaries() -> dict[str, list[dict]]:
    return plain_library(load_glossary_library())


def load_glossary_library() -> dict[str, list[dict]]:
    with _glossary_lock:
        if not GLOSSARIES_FILE.exists():
            return {}
        try:
            data = json.loads(GLOSSARIES_FILE.read_text(encoding="utf-8"))
        except (OSError, json.JSONDecodeError) as exc:
            raise ValueError("术语表文件读取失败，请检查 .proofreading_editor/glossaries.json") from exc
        return decode_library(data)


def _write_glossary_library(library: dict) -> None:
    GLOSSARIES_FILE.parent.mkdir(parents=True, exist_ok=True)
    temporary = None
    try:
        with tempfile.NamedTemporaryFile("w", encoding="utf-8", dir=GLOSSARIES_FILE.parent, prefix=".glossaries-", suffix=".tmp", delete=False) as stream:
            temporary = Path(stream.name)
            json.dump(encode_library(library), stream, ensure_ascii=False, indent=2)
            stream.flush()
            os.fsync(stream.fileno())
        os.replace(temporary, GLOSSARIES_FILE)
    finally:
        if temporary is not None:
            temporary.unlink(missing_ok=True)


def plan_glossary_save(payload: dict) -> dict:
    with _glossary_lock:
        return prepare_save(load_glossary_library(), payload)["plan"]


def save_glossary_library(payload: dict) -> dict:
    with _glossary_lock:
        prepared = prepare_save(load_glossary_library(), payload)
        library, synced = commit_save(prepared, payload)
        _write_glossary_library(library)
        return {"presets": library, "syncedPresets": synced}


def delete_glossary_library(name: str) -> dict:
    with _glossary_lock:
        library = remove_preset(load_glossary_library(), name)
        _write_glossary_library(library)
        return {"presets": library}


def save_glossary_preset(name: str, entries: list, previous_name: str | None = None) -> dict[str, list[dict]]:
    name = name.strip()
    if not name:
        raise ValueError("请填写术语表预设名称")
    if previous_name is not None and not isinstance(previous_name, str):
        raise ValueError("原预设名称需要是文字")
    normalized = normalize_entries(entries)
    with _glossary_lock:
        library = load_glossary_library()
        previous = {natural_key(row): row for row in library.get(previous_name, [])}
        for entry in normalized:
            if natural_key(entry) in previous:
                entry["_original"] = {"source": entry["source"], "caseSensitive": entry["caseSensitive"]}
        result = save_glossary_library({"name": name, "entries": normalized, "previousName": previous_name, "scope": "self"})
        return plain_library(result["presets"])


def delete_glossary_preset(name: str) -> dict[str, list[dict]]:
    return plain_library(delete_glossary_library(name)["presets"])
