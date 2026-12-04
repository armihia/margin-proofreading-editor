from __future__ import annotations

from dataclasses import asdict, dataclass
import re
from typing import Iterable


@dataclass
class Annotation:
    id: str
    start: int
    end: int
    comment: str

    def to_dict(self) -> dict:
        return asdict(self)

    @classmethod
    def from_dict(cls, value: dict) -> "Annotation":
        return cls(
            id=str(value["id"]),
            start=int(value["start"]),
            end=int(value["end"]),
            comment=str(value["comment"]),
        )


def render_annotated_text(text: str, annotations: Iterable[Annotation]) -> str:
    """Render annotations inline, using the format 【source（comment）】."""
    valid = [a for a in annotations if 0 <= a.start < a.end <= len(text)]
    # Work backwards so earlier offsets remain stable. Overlapping annotations are
    # intentionally skipped because nested proofreading notes are ambiguous.
    valid.sort(key=lambda a: (a.start, a.end), reverse=True)
    result = text
    next_start = len(text) + 1
    for annotation in valid:
        if annotation.end > next_start:
            continue
        source = result[annotation.start : annotation.end]
        result = (
            result[: annotation.start]
            + f"【{source}（{annotation.comment}）】"
            + result[annotation.end :]
        )
        next_start = annotation.start
    return result


def render_comments(text: str, annotations: Iterable[Annotation]) -> str:
    valid = sorted(
        (a for a in annotations if 0 <= a.start < a.end <= len(text)),
        key=lambda a: a.start,
    )
    return "\n".join(
        f"{index}. {text[a.start:a.end]} -> {a.comment}"
        for index, a in enumerate(valid, 1)
    )


def render_selected_annotated_text(
    text: str,
    annotations: Iterable[Annotation],
    selection: tuple[int, int] | None,
) -> str:
    """Render only the current selection and annotations intersecting it."""
    if selection is None:
        return ""
    start, end = selection
    if not 0 <= start < end <= len(text):
        return ""
    selected_annotations = [
        Annotation(
            id=annotation.id,
            start=max(annotation.start, start) - start,
            end=min(annotation.end, end) - start,
            comment=annotation.comment,
        )
        for annotation in annotations
        if annotation.start < end and annotation.end > start
    ]
    return render_annotated_text(text[start:end], selected_annotations)


def apply_template(
    template: str,
    text: str,
    annotations: Iterable[Annotation],
    selection: tuple[int, int] | None = None,
) -> str:
    annotations = list(annotations)
    values = {
        "ANNOTATED_TEXT": render_annotated_text(text, annotations),
        "PLAIN_TEXT": text,
        "COMMENTS": render_comments(text, annotations),
        "SELECTED_ANNOTATED_TEXT": render_selected_annotated_text(
            text, annotations, selection
        ),
    }

    def replace(match: re.Match) -> str:
        return values.get(match.group(1), match.group(0))

    return re.sub(r"\{\{\s*(ANNOTATED_TEXT|PLAIN_TEXT|COMMENTS|SELECTED_ANNOTATED_TEXT)\s*\}\}", replace, template)
