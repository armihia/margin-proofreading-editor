"""将不可翻译片段暂存为标记，并在流式或完整译文中恢复原文。"""

import re
import unicodedata


ATOMIC = re.compile(
    r"(?P<fence>^[ \t]*(?P<delimiter>`{3,}|~{3,})[^\n]*\n[\s\S]*?^[ \t]*(?P=delimiter)[ \t]*(?:\n|$))"
    r"|(?P<environment>\\begin\{(?P<env>equation\*?|align\*?|alignat\*?|gather\*?|multline\*?|flalign\*?|math|displaymath|verbatim\*?|lstlisting|minted|comment)\}[\s\S]*?\\end\{(?P=env)\})"
    r"|(?P<display>\$\$[\s\S]*?\$\$|\\\[[\s\S]*?\\\]|\\\([\s\S]*?\\\))"
    r"|(?P<inline_math>\$[^\n$]+\$)"
    r"|(?P<code>(?P<ticks>`+)[^\n]*?(?P=ticks))"
    r"|(?P<url>https?://[^\s<>]+|\b10\.\d{4,9}/[^\s<>]+)"
    r"|(?P<expression>\b[A-Za-z][A-Za-z0-9_]*\s*(?:[<>=≤≥]|!=)\s*[+-]?(?:\d+(?:\.\d+)?|\.\d+))"
    r"|(?P<identifier>\b[A-Za-z][A-Za-z0-9]*_[A-Za-z0-9_]+\b)"
    r"|(?P<symbol>[\u0370-\u03ff\u2070-\u209f∀∂∃∅∈∉∑−√∞∫≈≠≤≥]+)"
    r"|(?P<number>(?<!\w)[+-]?(?:\d+(?:[.,]\d+)*|\.\d+)(?:[eE][+-]?\d+)?%?(?!\w))",
    re.MULTILINE,
)
WHOLE_COMMAND = re.compile(r"(?:[A-Za-z]*cite[A-Za-z]*|[A-Za-z]*ref|label|url|path|includegraphics|input|include|bibliography|bibliographystyle|documentclass|usepackage|newcommand|renewcommand|providecommand|setlength|hspace|vspace)\*?$")


def _group_end(text: str, start: int) -> int:
    opener = text[start]
    closer = "}" if opener == "{" else "]"
    depth, cursor = 1, start + 1
    while cursor < len(text) and depth:
        if text[cursor] == "\\":
            cursor += 2
            continue
        if text[cursor] == opener:
            depth += 1
        elif text[cursor] == closer:
            depth -= 1
        cursor += 1
    return cursor if not depth else start


def _command_end(text: str, start: int) -> int:
    match = re.match(r"\\([A-Za-z@]+\*?|.)", text[start:])
    if not match:
        return start + 1
    command = match[1]
    cursor = start + len(match[0])
    whole = WHOLE_COMMAND.fullmatch(command)
    # 自然语言参数的正文需要翻译，标记只覆盖命令名和语法部分。
    if command in {"begin", "end"} or whole or command == "href":
        groups = 0
        while cursor < len(text):
            candidate = cursor
            while candidate < len(text) and text[candidate] in " \t":
                candidate += 1
            if candidate >= len(text) or text[candidate] not in "[{":
                break
            end = _group_end(text, candidate)
            if end <= candidate:
                break
            cursor = end
            groups += 1
            if command == "href" and groups == 1:
                break
            if command == "end":
                break
    return cursor


class ProtectedText:
    def __init__(self, text: str, source_format: str = "auto"):
        self.original = text
        self.prefix = "__KEEP_"
        while self.prefix in text:
            self.prefix += "_"
        self.pattern = re.compile(re.escape(self.prefix) + r"\d+__")
        self.values = {}
        self.ranges = []
        is_tex = source_format == "tex" or (source_format == "auto" and bool(re.search(r"\\(?:[A-Za-z]+|[%$])", text)))
        is_md = source_format in {"md", "auto"}
        output, cursor = [], 0
        while cursor < len(text):
            end = cursor
            if text[cursor] == "\\":
                match = ATOMIC.match(text, cursor)
                end = match.end() if match else _command_end(text, cursor)
            elif is_tex and text[cursor] == "%":
                newline = text.find("\n", cursor)
                end = len(text) if newline < 0 else newline + 1
            elif is_md and text.startswith("<!--", cursor):
                close = text.find("-->", cursor + 4)
                end = len(text) if close < 0 else close + 3
            elif is_md and (cursor == 0 or text[cursor - 1] == "\n"):
                comment = re.match(r"[ \t]*\[(?://|comment)\]:[^\n]*(?:\n|$)", text[cursor:], re.IGNORECASE)
                if comment:
                    end = cursor + comment.end()
            if end == cursor:
                match = ATOMIC.match(text, cursor)
                if match:
                    end = match.end()
            if end == cursor and is_tex and text[cursor] in "{}&":
                end = cursor + 1
            if end == cursor and unicodedata.category(text[cursor]) == "Sm":
                end = cursor + 1
            if end > cursor:
                self.ranges.append((cursor, end))
                token = f"{self.prefix}{len(self.values)}__"
                self.values[token] = text[cursor:end]
                output.append(token)
                cursor = end
            else:
                output.append(text[cursor])
                cursor += 1
        self.text = "".join(output)

    def has_prose(self) -> bool:
        remaining = self.text
        for token in self.values:
            remaining = remaining.replace(token, "")
        return any(character.isalpha() for character in remaining)

    def restore(self, translated: str, final: bool = True, validate: bool = True) -> str:
        if not self.values:
            return translated
        matches = list(self.pattern.finditer(translated))
        if final and validate:
            counts = {}
            for match in matches:
                counts[match[0]] = counts.get(match[0], 0) + 1
            if set(counts) != set(self.values) or any(count != 1 for count in counts.values()):
                raise ValueError("翻译服务改动或遗漏了公式、代码或注释的保护标记；请重试，或在 Prompt 中强调完整保留 __KEEP_...__ 标记")
        parts, cursor = [], 0
        for match in matches:
            parts.append(translated[cursor:match.start()])
            parts.append(self.values.get(match[0], match[0]))
            cursor = match.end()
        tail = translated[cursor:]
        if not final:
            # 暂不显示只到达一半的标记，避免流式译文闪现内部占位符。
            start = tail.rfind(self.prefix)
            if start >= 0 and re.fullmatch(re.escape(self.prefix) + r"\d*_?", tail[start:]):
                tail = tail[:start]
            for length in range(len(self.prefix) - 1, 0, -1):
                if tail.endswith(self.prefix[:length]):
                    tail = tail[:-length]
                    break
        return "".join(parts) + tail
