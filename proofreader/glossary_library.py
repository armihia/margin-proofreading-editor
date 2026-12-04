"""术语预设的条目身份、直接继承关系与联动保存；不负责文件读写。"""

from copy import deepcopy
from uuid import uuid4

from .glossary import normalize_entries


def term(entry: dict) -> dict:
    return {field: entry[field] for field in ("source", "target", "note", "caseSensitive")}


def natural_key(entry: dict) -> tuple:
    source, sensitive = entry.get("source", ""), entry.get("caseSensitive", False)
    if not isinstance(source, str) or not isinstance(sensitive, bool):
        raise ValueError("术语原词或大小写标识格式不正确")
    source = source.strip()
    return sensitive, source if sensitive else source.casefold()


def decode_library(data: dict) -> dict:
    if not isinstance(data, dict):
        raise ValueError("术语表文件格式不正确")
    library, used = {}, set()
    for name, entries in data.items():
        normalize_entries(entries)
        rows = []
        for entry in entries:
            visible = normalize_entries([entry])
            if not visible:
                continue
            row = visible[0]
            meta = entry.get("_meta", {})
            if not isinstance(meta, dict):
                raise ValueError("术语关联信息格式不正确")
            if meta.get("id"):
                if not isinstance(meta["id"], str) or meta["id"] in used:
                    raise ValueError("术语关联编号不正确或重复")
                row["id"] = meta["id"]
                used.add(meta["id"])
            revision = meta.get("revision", 0)
            if type(revision) is not int or revision < 0:
                raise ValueError("术语修订版本不正确")
            row["revision"] = revision
            if meta.get("inheritedFrom") is not None:
                origin = meta["inheritedFrom"]
                if not isinstance(origin, dict) or not isinstance(origin.get("preset"), str) or not isinstance(origin.get("entryId"), str):
                    raise ValueError("术语继承来源格式不正确")
                row["inheritedFrom"] = {"preset": origin["preset"], "entryId": origin["entryId"]}
            rows.append(row)
        library[str(name)] = rows
    return library


def encode_library(library: dict) -> dict:
    result = {}
    for name, rows in library.items():
        result[name] = []
        for row in rows:
            entry = term(row)
            if row.get("id"):
                entry["_meta"] = {"id": row["id"], "revision": row.get("revision", 0)}
                if row.get("inheritedFrom"):
                    entry["_meta"]["inheritedFrom"] = deepcopy(row["inheritedFrom"])
            result[name].append(entry)
    return result


def plain_library(library: dict) -> dict:
    return {name: [term(row) for row in rows] for name, rows in library.items()}


def _seed(library: dict) -> tuple:
    library, legacy = deepcopy(library), {}
    for name, rows in library.items():
        for row in rows:
            if not row.get("id"):
                row["id"] = str(uuid4())
                legacy[row["id"]] = {"source": row["source"], "caseSensitive": row["caseSensitive"]}
            row.setdefault("revision", 0)
    return library, legacy


def _find(rows: list, selector: dict) -> dict:
    if not isinstance(selector, dict):
        raise ValueError("术语关联标识格式不正确")
    if selector.get("id") or selector.get("entryId"):
        identifier = selector.get("id") or selector["entryId"]
        match = next((row for row in rows if row.get("id") == identifier), None)
    else:
        match = next((row for row in rows if natural_key(row) == natural_key(selector)), None)
    if match is None:
        raise ValueError("关联条目已不存在或已改名，请重新打开术语表管理")
    return match


def _parent(library: dict, origin: dict) -> tuple:
    if origin.get("entryId"):
        for name, rows in library.items():
            for row in rows:
                if row["id"] == origin["entryId"]:
                    return name, row
        raise ValueError("母条目已不存在，请重新选择继承来源")
    return origin["preset"], _find(library.get(origin["preset"], []), origin)


def _revision(item: dict) -> int:
    if not isinstance(item, dict) or type(item.get("revision")) is not int or item["revision"] < 0:
        raise ValueError("术语修订版本格式不正确")
    return item["revision"]


def _check_current(rows: list, expected) -> None:
    if expected is None:
        return
    if not isinstance(expected, list):
        raise ValueError("术语预设修订信息格式不正确")
    try:
        wanted = [(_find(rows, item)["id"], _revision(item)) for item in expected]
    except (KeyError, TypeError, ValueError) as exc:
        raise ValueError("当前预设已有其他修改，请重新打开后保存；草稿尚未覆盖到文件") from exc
    if wanted != [(row["id"], row["revision"]) for row in rows]:
        raise ValueError("当前预设已有其他修改，请重新打开后保存；草稿尚未覆盖到文件")


def _detach_missing(library: dict) -> None:
    present = {(name, row["id"]) for name, rows in library.items() for row in rows}
    for rows in library.values():
        for row in rows:
            origin = row.get("inheritedFrom")
            if origin and (origin["preset"], origin["entryId"]) not in present:
                row.pop("inheritedFrom", None)


def _ref(name: str, row: dict, legacy: dict) -> dict:
    identity = legacy.get(row["id"], {"id": row["id"]})
    return {"preset": name, **identity, "revision": row["revision"]}


def prepare_save(library: dict, payload: dict) -> dict:
    if not isinstance(payload, dict):
        raise ValueError("术语预设请求需要是对象")
    name, previous = payload.get("name", ""), payload.get("previousName")
    if not isinstance(name, str) or not name.strip():
        raise ValueError("请填写术语表预设名称")
    name = name.strip()
    if previous is not None and not isinstance(previous, str):
        raise ValueError("原预设名称需要是文字")
    before, legacy = _seed(library)
    if name in before and previous != name:
        raise ValueError("已有同名术语表预设，请换一个名称")
    if previous and previous not in before:
        raise ValueError("原术语表预设已不存在，请重新打开术语表管理")
    old_rows = before.get(previous, [])
    _check_current(old_rows, payload.get("currentVersion"))
    entries = payload.get("entries", [])
    normalize_entries(entries)
    rows, changed, identifiers = [], [], set()
    for entry in entries:
        visible = normalize_entries([entry])
        if not visible:
            continue
        values = visible[0]
        old = None
        if entry.get("id"):
            old = _find(old_rows, {"id": entry["id"]})
        elif entry.get("_original") is not None:
            if not isinstance(entry["_original"], dict):
                raise ValueError("原术语标识格式不正确")
            old = _find(old_rows, entry["_original"])
        row = {**values, "id": old["id"] if old else str(uuid4()), "revision": old["revision"] if old else 0}
        if row["id"] in identifiers:
            raise ValueError("同一条术语不能重复出现在预设中")
        identifiers.add(row["id"])
        origin = old.get("inheritedFrom") if old else entry.get("inheritedFrom")
        baseline = old
        if origin:
            if not isinstance(origin, dict) or not isinstance(origin.get("preset"), str):
                raise ValueError("继承来源格式不正确")
            try:
                parent_name, parent = _parent(before, origin)
            except ValueError:
                if not old:
                    raise
            else:
                if not old and parent_name in {name, previous}:
                    raise ValueError("不能从当前预设自身继承条目")
                row["inheritedFrom"] = {"preset": parent_name, "entryId": parent["id"]}
                baseline = baseline or parent
        rows.append(row)
        if baseline and term(baseline) != values:
            changed.append({"row": row, "before": term(baseline), "after": values})
    stage = deepcopy(before)
    if previous and previous != name:
        del stage[previous]
    stage[name] = rows
    if previous and previous != name:
        for items in stage.values():
            for row in items:
                if row.get("inheritedFrom", {}).get("preset") == previous:
                    row["inheritedFrom"]["preset"] = name
    _detach_missing(stage)
    targets = {"parent": {}, "all": {}}
    changes = []
    for change in changed:
        row, values = change["row"], change["after"]
        patch = {field: value for field, value in values.items() if change["before"][field] != value}
        origin = row.get("inheritedFrom")
        parents, relatives = [], []
        if origin:
            parent = _find(stage[origin["preset"]], origin)
            parents.append((origin["preset"], parent))
            relatives.extend(parents)
            relatives.extend((preset, item) for preset, items in stage.items() if preset != name for item in items if item.get("inheritedFrom") == origin)
        else:
            relatives.extend((preset, item) for preset, items in stage.items() if preset != name for item in items if item.get("inheritedFrom") == {"preset": name, "entryId": row["id"]})
        if not relatives:
            continue
        changes.append({"before": change["before"], "after": values, "parent": origin["preset"] if origin else None, "presets": sorted({preset for preset, _ in relatives})})
        for scope, affected in (("parent", parents), ("all", relatives)):
            for preset, item in affected:
                key = (preset, item["id"])
                existing = targets[scope].setdefault(key, {})
                if any(field in existing and existing[field] != value for field, value in patch.items()):
                    raise ValueError("多条修改指向同一母术语且内容不同，请分别保存")
                existing.update(patch)
    expected = {"currentVersion": [_ref(previous or name, row, legacy) for row in old_rows]}
    for scope in ("parent", "all"):
        expected[scope] = [_ref(preset, _find(before[preset], {"id": identifier}), legacy) for preset, identifier in sorted(targets[scope])]
    plan = {"hasLinkedChanges": bool(changes), "changes": changes, "expected": expected, "parentPresets": sorted({preset for preset, _ in targets["parent"]}), "allPresets": sorted({preset for preset, _ in targets["all"]})}
    return {"before": before, "stage": stage, "name": name, "previous": previous, "targets": targets, "plan": plan}


def commit_save(prepared: dict, payload: dict) -> tuple:
    scope = payload.get("scope", "self")
    if not isinstance(scope, str) or scope not in {"self", "parent", "all"}:
        raise ValueError("未知的联动保存范围")
    before, stage = prepared["before"], prepared["stage"]
    expected = payload.get("expected")
    if expected is not None:
        if not isinstance(expected, dict):
            raise ValueError("联动修订信息格式不正确")
        _check_current(before.get(prepared["previous"], []), expected.get("currentVersion"))
    if scope != "self":
        if not isinstance(expected, dict) or not isinstance(expected.get(scope), list) or not isinstance(expected.get("currentVersion"), list):
            raise ValueError("请先确认联动范围后再保存")
        try:
            wanted = sorted((item["preset"], _find(before[item["preset"]], item)["id"], _revision(item)) for item in expected[scope])
            actual = sorted((preset, identifier, _find(before[preset], {"id": identifier})["revision"]) for preset, identifier in prepared["targets"][scope])
        except (KeyError, TypeError, ValueError) as exc:
            raise ValueError("联动范围已改变，请重新确认后保存") from exc
        if wanted != actual:
            raise ValueError("联动范围或条目已有其他修改，请重新确认后保存")
        for (preset, identifier), values in prepared["targets"][scope].items():
            _find(stage[preset], {"id": identifier}).update(values)
    for preset, entries in stage.items():
        try:
            normalize_entries(entries)
        except ValueError as exc:
            raise ValueError(f"预设“{preset}”存在冲突：{exc}") from exc
    _detach_missing(stage)
    originals = {row["id"]: row for rows in before.values() for row in rows}
    synced = set()
    for preset, rows in stage.items():
        for row in rows:
            old = originals.get(row["id"])
            if old and term(old) != term(row):
                row["revision"] = old["revision"] + 1
                if preset != prepared["name"]:
                    synced.add(preset)
    return stage, sorted(synced)


def remove_preset(library: dict, name: str) -> dict:
    stage, _ = _seed(library)
    if name not in stage:
        raise ValueError("术语表预设已不存在")
    del stage[name]
    _detach_missing(stage)
    return stage
