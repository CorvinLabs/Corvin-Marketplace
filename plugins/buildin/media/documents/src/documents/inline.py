"""The small inline markup of text fields. The console's ``components/documents/Inline.tsx`` follows the same rules.

``**bold**``, ``*italic*``, ``***both***``, ``__underline__``, ``~~strike~~``, `` `code` ``, ``[label](https://url)``.
A marker counts only at the edge of words (``5*3*2`` and ``snake_case`` are text), runs of three and more ``_`` or ``~``
are text, and a backslash before a marker makes it text.
"""
from __future__ import annotations

import re

_INLINE = re.compile(
    r"\\(?P<esc>[\\*_~`\[\]])"
    r"|`(?P<c>[^`\n]+)`"
    r"|(?<!\*)\*\*\*(?![\s*])(?P<bi>[^*]+?)(?<![\s\\])\*\*\*(?!\*)"
    r"|(?<!\*)\*\*(?![\s*])(?P<b>.+?)(?<![\s\\])\*\*(?!\*)"
    r"|(?<![\w_])__(?![\s_])(?P<u>.+?)(?<![\s_\\])__(?![\w_])"
    r"|(?<!~)~~(?![\s~])(?P<s>.+?)(?<![\s~\\])~~(?!~)"
    r"|\[(?P<label>(?:\\.|[^\]\\])+)\]\((?P<url>(?:https?://|mailto:)(?:[^()\s]|\([^()\s]*\))+)\)"
    r"|(?<![\w*])\*(?![\s*])(?P<i>[^*]*?[^*\s\\])\*(?![\w*])",
    re.DOTALL)
_MARKS = {"b": "b", "u": "u", "s": "s", "i": "i", "bi": "bi"}


def spans(text: str, marks: frozenset = frozenset(), url: str | None = None):
    """``(text, marks, url)`` pieces of the inline markup; marks may nest."""
    position = 0
    for match in _INLINE.finditer(text):
        if match.start() > position:
            yield text[position:match.start()], marks, url
        groups = match.groupdict()
        if groups["esc"] is not None:
            yield groups["esc"], marks, url
        elif groups["c"] is not None:
            yield groups["c"], marks | {"c"}, url
        elif groups["label"] is not None:
            yield from spans(groups["label"], marks, groups["url"])
        else:
            key = next(k for k in _MARKS if groups[k] is not None)
            yield from spans(groups[key], marks | set(_MARKS[key]), url)
        position = match.end()
    if position < len(text):
        yield text[position:], marks, url


def plain(text: str) -> str:
    """What a reader sees, without the markup."""
    return "".join(piece for piece, _, _ in spans(text))


def literal(text: str) -> str:
    """Text from elsewhere (an imported file, a spreadsheet) that must show exactly as it is."""
    if all(not marks and url is None for _, marks, url in spans(text)) and plain(text) == text:
        return text
    return re.sub(r"([\\*_~`\[\]])", r"\\\1", text)
