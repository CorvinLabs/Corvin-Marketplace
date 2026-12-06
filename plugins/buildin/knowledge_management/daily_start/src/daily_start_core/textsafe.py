"""Input hygiene for everything a person types or dictates into Daily Start.

One function decides what an entry title or a command may look like, so the panel, the
chat command and the examples all obey the same rule:

* Unicode is normalised to NFC (a composed and a decomposed "ä" are the same title);
* control characters and invisible format characters (zero-width spaces, bidi overrides,
  the BOM) are removed - a bidi override can make "evil.exe" read as "exe.live";
* every run of whitespace, newlines included, becomes one space (a title is one line; the
  knowledge base stores it in YAML frontmatter and the chat shows it as one line);
* an empty result and a result longer than the limit are refused with a sentence a person
  can act on, never silently cut.

Emoji and every letter of every script stay as typed.
"""
from __future__ import annotations

import re
import unicodedata

#: Longest command a person can type or dictate (characters after normalisation).
MAX_COMMAND = 500
#: Longest title of one entry.
MAX_TITLE = 200

_WS = re.compile(r"\s+")


class InputError(ValueError):
    """A refused input; ``str(exc)`` is the sentence shown to the person."""


def _keep(ch: str) -> bool:
    cat = unicodedata.category(ch)
    if cat == "Cc":                     # control characters (newlines become spaces before this runs)
        return False
    if cat == "Cf":                     # format: zero-width, bidi controls, BOM, soft hyphen
        return False
    if cat in ("Cs", "Co", "Cn"):       # lone surrogates, private use, unassigned
        return False
    return True


def clean(raw: object, *, limit: int, what: str = "Text") -> str:
    """Return the cleaned text or raise :class:`InputError`."""
    if raw is None:
        raise InputError(f"{what} is missing.")
    if not isinstance(raw, str):
        raise InputError(f"{what} muss Text sein.")
    # bound the work before normalising: NFC can expand, a megabyte of input is refused outright
    if len(raw) > limit * 8:
        raise InputError(f"{what} is too long (at most {limit} characters).")
    text = unicodedata.normalize("NFC", raw)
    text = _WS.sub(" ", text)
    text = "".join(ch for ch in text if _keep(ch))
    text = _WS.sub(" ", text).strip()
    if not text:
        raise InputError(f"{what} is empty.")
    if len(text) > limit:
        raise InputError(f"{what} is too long ({len(text)} characters, at most {limit}).")
    return text


def clean_title(raw: object) -> str:
    return clean(raw, limit=MAX_TITLE, what="The entry")


def clean_command(raw: object) -> str:
    return clean(raw, limit=MAX_COMMAND, what="The command")
