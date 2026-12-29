"""The document model: a versioned JSON document that the person and the agent edit through ops (NOTE-0039).

Text fields carry a small inline markup: ``**bold**``, ``*italic*``, ``__underline__``, ``~~strike~~``,
`` `code` `` and ``[label](https://url)``.
"""
from __future__ import annotations

import contextlib
import copy
import hashlib
import json
import math
import os
import re
import shutil
import tempfile
import time
import uuid
from pathlib import Path
from typing import Any, Callable, Iterator

from . import render

MAX_BLOCKS, MAX_TEXT, MAX_TITLE = 2000, 20_000, 200
MAX_ITEMS, MAX_ROWS, MAX_COLS = 500, 200, 20
MAX_LAYERS = 2000
MAX_HISTORY = 50
MAX_ASSET_BYTES, MAX_DOC_ASSET_BYTES = 25 * 1024 * 1024, 200 * 1024 * 1024
ACTORS = ("user", "agent")
ALIGNS = ("left", "center", "right", "justify")
PAGES = {"A4": (210.0, 297.0), "Letter": (215.9, 279.4)}
ORIENTATIONS = ("portrait", "landscape")
MARGINS = {"narrow": 12.7, "normal": 25.0, "wide": 38.0}
THEMES = {
    "corvin": {"body": "Calibri", "head": "Calibri", "accent": "#b86e0f", "ink": "#1c1f2a", "size": 11},
    "plain": {"body": "Times New Roman", "head": "Times New Roman", "accent": "#000000", "ink": "#000000", "size": 12},
    "business": {"body": "Arial", "head": "Arial", "accent": "#1f4e79", "ink": "#222222", "size": 11},
}
DEFAULT_SETTINGS = {"page": "A4", "orientation": "portrait", "margins": "normal", "theme": "corvin",
                    "header": "", "footer": "", "page_numbers": True}
TYPES: dict[str, tuple[str, ...]] = {
    "heading": ("text", "level", "align"),
    "paragraph": ("text", "align", "style"),
    "list": ("items", "ordered"),
    "table": ("rows", "header", "source"),
    "image": ("width_mm", "caption", "align"),
    "drawing": ("width_mm", "caption", "align"),
    "code": ("text",),
    "page_break": (),
    "toc": (),
}


class DocumentError(ValueError):
    """An op or a document breaks a rule; the message names the field."""


def new_id() -> str:
    return uuid.uuid4().hex[:8]


def new_document(title: str) -> dict:
    return {"doc_id": uuid.uuid4().hex[:12], "title": _text(title, "title", MAX_TITLE), "version": 0,
            "settings": dict(DEFAULT_SETTINGS), "blocks": []}


def load(path: Path) -> dict:
    try:
        return json.loads(path.read_text(encoding="utf-8"))
    except FileNotFoundError:
        raise DocumentError("no such document") from None
    except (UnicodeDecodeError, json.JSONDecodeError):
        raise DocumentError("this is not a document file") from None


def _replace(tmp: str | Path, path: Path) -> None:
    """``os.replace``, repeated for a moment: on Windows it fails while another thread reads the file."""
    for attempt in range(40):
        try:
            os.replace(tmp, path)
            return
        except PermissionError:
            if attempt == 39:
                raise
            time.sleep(0.025)


def save(path: Path, document: dict) -> None:
    fd, tmp = tempfile.mkstemp(dir=path.parent, suffix=".tmp")
    with os.fdopen(fd, "w", encoding="utf-8") as fh:
        json.dump(document, fh, ensure_ascii=False, indent=1)
    _replace(tmp, path)


@contextlib.contextmanager
def locked(path: Path) -> Iterator[None]:
    with open(f"{path}.lock", "a+") as fh:
        if os.name == "nt":
            import msvcrt

            fh.seek(0)
            msvcrt.locking(fh.fileno(), msvcrt.LK_LOCK, 1)
            try:
                yield
            finally:
                fh.seek(0)
                msvcrt.locking(fh.fileno(), msvcrt.LK_UNLCK, 1)
        else:
            import fcntl

            fcntl.flock(fh, fcntl.LOCK_EX)
            yield


def assets_dir(path: Path) -> Path:
    return path.with_name("assets")


# ── validation ───────────────────────────────────────────────────────────────

def _text(value: Any, field: str, limit: int = MAX_TEXT) -> str:
    if not isinstance(value, str) or len(value) > limit:
        raise DocumentError(f"{field} must be text of at most {limit} characters")
    value = value.replace("\r\n", "\n").replace("\r", "\n")
    # XML 1.0 cannot hold these; a .docx with one of them does not open.
    if any((ord(c) < 32 and c not in "\n\t") or 0xD800 <= ord(c) <= 0xDFFF or ord(c) in (0xFFFE, 0xFFFF)
           for c in value):
        raise DocumentError(f"{field} contains a control character")
    return value


def _number(value: Any, field: str, low: float, high: float) -> float:
    if isinstance(value, bool) or not isinstance(value, (int, float)) or not math.isfinite(value) \
            or not low <= value <= high:
        raise DocumentError(f"{field} must be a number from {low:g} to {high:g}")
    return value


def _one_of(value: Any, choices: Any, field: str) -> str:
    if not isinstance(value, str) or value not in choices:
        raise DocumentError(f"{field} must be one of {', '.join(choices)}")
    return value


def _flag(value: Any, field: str) -> bool:
    if not isinstance(value, bool):
        raise DocumentError(f"{field} must be true or false")
    return value


def _field(kind: str, key: str, value: Any) -> Any:
    if key == "text":
        return _text(value, key)
    if key == "caption":
        return _text(value, key, 500)
    if key == "level":
        return int(_number(value, key, 1, 3))
    if key == "align":
        return _one_of(value, ALIGNS, key)
    if key == "style":
        return _one_of(value, ("normal", "quote"), key)
    if key in ("ordered", "header"):
        return _flag(value, key)
    if key == "source":  # the workbook range a table was taken from, so it can be refreshed
        if value is None:
            return None
        if not isinstance(value, dict) or set(value) != {"wb_id", "sheet_id", "range"} \
                or not all(isinstance(v, str) and re.fullmatch(r"[A-Za-z0-9:]{1,32}", v) for v in value.values()):
            raise DocumentError("source must name wb_id, sheet_id and range")
        return value
    if key == "width_mm":
        return _number(value, key, 10, 400)
    if key == "items":
        if not isinstance(value, list) or not value or len(value) > MAX_ITEMS:
            raise DocumentError(f"items must be a list of 1 to {MAX_ITEMS} texts")
        return [_text(item, "items") for item in value]
    if key == "rows":
        if not isinstance(value, list) or not value or len(value) > MAX_ROWS \
                or not all(isinstance(r, list) and 1 <= len(r) <= MAX_COLS for r in value):
            raise DocumentError(f"rows must be 1 to {MAX_ROWS} lists of 1 to {MAX_COLS} cells")
        width = max(len(r) for r in value)
        return [[_text(c, "cell", 5000) for c in r] + [""] * (width - len(r)) for r in value]
    raise DocumentError(f"unknown field {key} for a {kind} block")


def _fields(kind: str, raw: dict) -> dict:
    unknown = set(raw) - set(TYPES[kind])
    if unknown:
        raise DocumentError(f"unknown field for a {kind} block: {', '.join(sorted(unknown))}")
    return {key: _field(kind, key, value) for key, value in raw.items()}


def check_settings(raw: Any) -> dict:
    if not isinstance(raw, dict) or set(raw) - set(DEFAULT_SETTINGS):
        raise DocumentError(f"settings may hold {', '.join(DEFAULT_SETTINGS)}")
    out = {}
    for key, value in raw.items():
        if key == "page":
            out[key] = _one_of(value, PAGES, key)
        elif key == "orientation":
            out[key] = _one_of(value, ORIENTATIONS, key)
        elif key == "margins":
            out[key] = _one_of(value, MARGINS, key)
        elif key == "theme":
            out[key] = _one_of(value, THEMES, key)
        elif key == "page_numbers":
            out[key] = _flag(value, key)
        else:
            out[key] = _text(value, key, 300)
    return out


def text_width_mm(settings: dict) -> float:
    width, height = PAGES[settings["page"]]
    if settings["orientation"] == "landscape":
        width = height
    return width - 2 * MARGINS[settings["margins"]]


# ── media ────────────────────────────────────────────────────────────────────

def image_suffix(data: bytes) -> str:
    if data.startswith(b"\x89PNG"):
        return ".png"
    if data.startswith(b"\xff\xd8\xff"):
        return ".jpg"
    raise DocumentError("not a PNG or JPEG file")


def readable_picture(data: bytes) -> bytes:
    """PNG or JPEG bytes every office library can place: a damaged picture is refused, an odd one (CMYK, a phone's
    MPO, a JPEG without the usual header) is written again."""
    import io

    from PIL import Image, ImageOps

    try:
        with Image.open(io.BytesIO(data)) as image:
            if image.format not in ("PNG", "JPEG", "MPO"):
                raise DocumentError("not a PNG or JPEG file")
            if image.width * image.height > 80_000_000:
                raise DocumentError("the picture has more than 80 million pixels")
            image.load()
            plain = image.format == "PNG" or (image.format == "JPEG" and image.mode in ("RGB", "L")
                                              and data[6:10] in (b"JFIF", b"Exif"))
            if plain:
                return data
            out = io.BytesIO()
            ImageOps.exif_transpose(image).convert("RGB").save(out, "JPEG", quality=92)
            return out.getvalue()
    except DocumentError:
        raise
    except Exception:  # noqa: BLE001 - Pillow raises many types for a broken file
        raise DocumentError("the picture is damaged and cannot be read") from None


def _drop_unused(path: Path) -> None:
    """Files no stored state names any more (replaced pictures, refused ops); the last hour is left alone."""
    known = "".join(p.read_text(encoding="utf-8", errors="replace")
                    for p in path.parent.rglob("*.json"))
    for file in assets_dir(path).iterdir():
        if file.name not in known and time.time() - file.stat().st_mtime > 3600:
            file.unlink(missing_ok=True)


def add_asset(path: Path, data: bytes) -> str:
    """Store bytes named by their sha256, so deleting the original never breaks the document."""
    if len(data) > MAX_ASSET_BYTES:
        raise DocumentError("the picture is larger than 25 MB")
    image_suffix(data)
    data = readable_picture(data)
    name = hashlib.sha256(data).hexdigest() + image_suffix(data)
    folder = assets_dir(path)
    folder.mkdir(exist_ok=True)
    target = folder / name
    if not target.exists() or target.stat().st_size != len(data):  # also one a crash left half written
        def full() -> bool:
            return sum(p.stat().st_size for p in folder.iterdir()) + len(data) > MAX_DOC_ASSET_BYTES

        if full():
            _drop_unused(path)
            if full():
                raise DocumentError("the document's pictures would exceed 200 MB")
        partial = folder / f"{new_id()}.part"
        partial.write_bytes(data)
        _replace(partial, target)
    return name


def _read(source: Any) -> bytes:
    src = Path(source) if isinstance(source, str) else None
    if src is None or not src.is_file():
        raise DocumentError("file not found")
    if src.stat().st_size > MAX_ASSET_BYTES:
        raise DocumentError("the picture is larger than 25 MB")
    return src.read_bytes()


def _drawing_content(path: Path, raw: dict) -> dict:
    """Layers from ``layers`` (given by the agent) or from a Paint canvas file, plus their rendered PNG."""
    scene_dir = None
    if "file" in raw:
        src = Path(str(raw["file"]))
        try:
            layers = json.loads(src.read_text(encoding="utf-8"))["layers"]
        except (OSError, ValueError, KeyError, TypeError):
            raise DocumentError("this is not a Paint canvas file") from None
        scene_dir = src.parent / "assets"
    else:
        layers = raw.get("layers")
    if not isinstance(layers, list) or not layers or len(layers) > MAX_LAYERS:
        raise DocumentError(f"a drawing needs 1 to {MAX_LAYERS} layers")
    layers = copy.deepcopy(layers)
    for number, layer in enumerate(layers):
        if not isinstance(layer, dict):
            raise DocumentError("every layer must be an object")
        layer.setdefault("layer_id", f"l{number}")
        kind = layer.get("type")
        if kind is None:
            layer["type"] = kind = "text" if "text" in layer else "stroke_group"
        if kind == "stroke_group":  # what Paint needs to open the drawing again
            strokes = layer.get("strokes")
            if not isinstance(strokes, list) or not all(isinstance(s, dict) and s.get("points") for s in strokes):
                raise DocumentError("a stroke_group needs strokes with points")
            for stroke in strokes:
                stroke.setdefault("color", "#24292f")
                stroke.setdefault("width", 3)
        if kind == "image":
            ref = str(layer.get("asset_ref", ""))
            found = sorted(scene_dir.glob(f"{ref}.*")) if scene_dir and ref.isalnum() else []
            if found:
                layer["asset"] = add_asset(path, found[0].read_bytes())
            elif not (re.fullmatch(r"[0-9a-f]{64}\.(png|jpg)", str(layer.get("asset", "")))
                      and (assets_dir(path) / layer["asset"]).is_file()):
                raise DocumentError("a picture of the drawing is missing")
        elif kind not in ("stroke_group", "text"):
            raise DocumentError("layer type must be stroke_group, text or image")
    try:
        json.dumps(layers, allow_nan=False)
    except (ValueError, TypeError):
        raise DocumentError("a drawing holds only finite numbers and text") from None
    try:
        png = render.render_png(layers, assets_dir(path))
    except ImportError:
        raise
    except Exception:  # noqa: BLE001 - a malformed stroke is the caller's mistake
        raise DocumentError("the drawing has a layer that cannot be drawn") from None
    return {"layers": layers, "asset": add_asset(path, png)}


def _new_block(path: Path, raw: Any, actor: str) -> dict:
    if not isinstance(raw, dict) or not isinstance(raw.get("type"), str) or raw["type"] not in TYPES:
        raise DocumentError(f"block.type must be one of {', '.join(TYPES)}")
    kind = raw["type"]
    extra = {"image": ("file", "asset"), "drawing": ("file", "layers")}.get(kind, ())
    block = {"block_id": new_id(), "type": kind, "added_by": actor,
             **_fields(kind, {k: v for k, v in raw.items() if k not in ("type", "block_id", "added_by",
                                                                         "edited_by", *extra)})}
    required = {"heading": "text", "paragraph": "text", "code": "text", "list": "items", "table": "rows"}.get(kind)
    if required and required not in block:
        raise DocumentError(f"a {kind} block needs {required}")
    if kind == "heading":
        block.setdefault("level", 1)
    if kind == "image":
        block["asset"] = add_asset(path, _read(raw.get("file")))
    if kind == "drawing":
        block.update(_drawing_content(path, raw))
        block.setdefault("width_mm", _natural_width(assets_dir(path) / block["asset"]))
    if kind == "image":
        block.setdefault("width_mm", 120)
    return block


def _natural_width(png: Path) -> int:
    """A drawing as large as it was drawn: the whole Paint sheet is 160 mm wide, a small sketch stays small."""
    pixels = int.from_bytes(png.read_bytes()[16:20], "big")  # IHDR width
    return max(30, min(160, round(pixels / (render.WIDTH * render.SCALE) * 160)))


# ── markdown ─────────────────────────────────────────────────────────────────

def from_markdown(text: str) -> list[dict]:
    """The blocks a piece of Markdown means; inline markup stays in the text."""
    lines = _text(text, "markdown", 500_000).split("\n")
    blocks: list[dict] = []
    para: list[str] = []
    i = 0

    def flush() -> None:
        if para:
            blocks.append({"type": "paragraph", "text": " ".join(s.strip() for s in para)})
            para.clear()

    while i < len(lines):
        line = lines[i]
        stripped = line.strip()
        heading = re.match(r"(#{1,6})\s+(.*)", stripped)
        item = re.match(r"(\s*)([-*+]|\d+[.)])\s+(.*)", line)
        if stripped.startswith("```"):
            flush()
            code = []
            i += 1
            while i < len(lines) and not lines[i].strip().startswith("```"):
                code.append(lines[i])
                i += 1
            blocks.append({"type": "code", "text": "\n".join(code)})
        elif not stripped:
            flush()
        elif heading:
            flush()
            blocks.append({"type": "heading", "level": min(len(heading[1]), 3), "text": heading[2]})
        elif stripped in ("---pagebreak---", "\\newpage", "<!-- pagebreak -->"):
            flush()
            blocks.append({"type": "page_break"})
        elif stripped == "[TOC]":
            flush()
            blocks.append({"type": "toc"})
        elif stripped.startswith("|"):
            flush()
            rows = []
            while i < len(lines) and lines[i].strip().startswith("|"):
                cells = [c.strip() for c in lines[i].strip().strip("|").split("|")]
                if not all(re.fullmatch(r":?-{2,}:?", c) for c in cells):
                    rows.append(cells)
                i += 1
            i -= 1
            if rows:
                blocks.append({"type": "table", "rows": rows, "header": True})
        elif stripped.startswith(">"):
            flush()
            quote = stripped[1:].strip()
            while i + 1 < len(lines) and lines[i + 1].strip().startswith(">"):
                i += 1
                quote += " " + lines[i].strip()[1:].strip()
            blocks.append({"type": "paragraph", "style": "quote", "text": quote})
        elif item:
            flush()
            ordered = item[2][0].isdigit()
            entry = ("  " if len(item[1]) >= 2 else "") + item[3]
            last = blocks[-1] if blocks else None
            continues = i > 0 and re.match(r"\s*([-*+]|\d+[.)])\s+", lines[i - 1])
            if last and last["type"] == "list" and continues and (last["ordered"] == ordered or item[1]):
                last["items"].append(entry)
            else:
                blocks.append({"type": "list", "ordered": ordered, "items": [entry]})
        else:
            para.append(line)
        i += 1
    flush()
    return blocks


def to_markdown(document: dict) -> str:
    out: list[str] = []
    for block in document["blocks"]:
        kind = block["type"]
        if kind == "heading":
            out.append("#" * block["level"] + " " + block["text"])
        elif kind == "paragraph":
            out.append(("> " if block.get("style") == "quote" else "") + block["text"])
        elif kind == "list":
            out.append("\n".join(
                f"{'  ' if i.startswith('  ') else ''}{'1.' if block.get('ordered') else '-'} {i.strip()}"
                for i in block["items"]))
        elif kind == "table":
            rows = ["| " + " | ".join(c.replace("\n", " ") for c in r) + " |" for r in block["rows"]]
            rows.insert(1, "|" + " --- |" * len(block["rows"][0]))
            out.append("\n".join(rows))
        elif kind == "code":
            out.append("```\n" + block["text"] + "\n```")
        elif kind in ("image", "drawing"):
            out.append(f"*[{kind}{': ' + block['caption'] if block.get('caption') else ''}]*")
        elif kind == "page_break":
            out.append("<!-- pagebreak -->")
        elif kind == "toc":
            out.append("[TOC]")
    return "\n\n".join(out) + "\n"


# ── ops ──────────────────────────────────────────────────────────────────────

def _find(document: dict, block_id: Any) -> tuple[int, dict]:
    for index, block in enumerate(document["blocks"]):
        if block["block_id"] == block_id:
            return index, block
    raise DocumentError(f"no block {block_id}")


def _position(document: dict, op: dict) -> int:
    if op.get("after") is not None:
        return _find(document, op["after"])[0] + 1
    if op.get("index") is not None:
        return int(_number(op["index"], "index", 0, MAX_BLOCKS))
    return len(document["blocks"])


def _insert(path: Path, document: dict, at: int, raws: list, actor: str) -> None:
    if len(document["blocks"]) + len(raws) > MAX_BLOCKS:
        raise DocumentError(f"a document holds at most {MAX_BLOCKS} blocks")
    document["blocks"][at:at] = [_new_block(path, raw, actor) for raw in raws]


def _apply_one(path: Path, document: dict, op: dict, actor: str, stale: bool) -> None:
    def guard(*items: dict) -> None:
        # ADR-2371 rule: an agent that has not seen the latest version may not touch the person's work.
        if actor == "agent" and stale and any(i["added_by"] == "user" or i.get("edited_by") == "user" for i in items):
            raise DocumentError("the person changed this document since you read it; run show again")

    def touched(block: dict) -> None:
        if actor == "user":
            block["edited_by"] = "user"

    name = op.get("op")
    if name in ("set_title", "set_settings"):
        mine = document.setdefault("user_set", [])
        if actor == "user" and name not in mine:
            mine.append(name)
        elif actor == "agent" and stale and name in mine:
            raise DocumentError("the person changed this document since you read it; run show again")
    if name == "set_title":
        document["title"] = _text(op.get("title"), "title", MAX_TITLE)
    elif name == "set_settings":
        document["settings"].update(check_settings(op.get("settings")))
    elif name == "add_block":
        block_raw = op.get("block")
        _insert(path, document, _position(document, op), [block_raw], actor)
        if op.get("block_id"):
            wanted = str(op["block_id"])
            if not re.fullmatch(r"[0-9a-f]{8}", wanted) or any(b["block_id"] == wanted for b in document["blocks"]):
                raise DocumentError("block_id must be 8 unused hex characters")
            at = min(_position(document, op), len(document["blocks"]) - 1)
            document["blocks"][at]["block_id"] = wanted
    elif name == "add_markdown":
        blocks = from_markdown(op.get("markdown"))
        if not blocks:
            raise DocumentError("the markdown holds no text")
        _insert(path, document, _position(document, op), blocks, actor)
    elif name == "update_block":
        _, block = _find(document, op.get("block_id"))
        guard(block)
        fields = op.get("fields")
        if not isinstance(fields, dict) or not fields:
            raise DocumentError("update_block needs fields")
        content = {}
        if block["type"] == "drawing" and ("layers" in fields or "file" in fields):
            content = _drawing_content(path, fields)
        elif block["type"] == "image" and "file" in fields:
            content = {"asset": add_asset(path, _read(fields["file"]))}
        rest = {k: v for k, v in fields.items() if k not in ("file", "layers")}
        block.update(_fields(block["type"], rest))
        block.update(content)
        touched(block)
    elif name == "convert_block":
        _, block = _find(document, op.get("block_id"))
        guard(block)
        _convert(block, op)
        touched(block)
    elif name == "remove_block":
        index, block = _find(document, op.get("block_id"))
        guard(block)
        del document["blocks"][index]
    elif name == "duplicate_block":
        index, block = _find(document, op.get("block_id"))
        clone = copy.deepcopy(block)
        clone["block_id"], clone["added_by"] = new_id(), actor
        clone.pop("edited_by", None)
        _insert_clone(document, index + 1, clone)
    elif name == "move_block":
        index, block = _find(document, op.get("block_id"))
        guard(block)
        target = int(_number(op.get("index"), "index", 0, MAX_BLOCKS))
        del document["blocks"][index]
        document["blocks"].insert(target, block)
    elif name == "replace_text":
        find = _text(op.get("find"), "find", 500)
        replace = _text(op.get("replace"), "replace", 500)
        if not find:
            raise DocumentError("find must not be empty")
        for block in document["blocks"]:
            changed = _replaced(block, find, replace)
            if changed:
                guard(block)
                block.update(changed)
                touched(block)
    else:
        raise DocumentError(f"unknown op: {name}")


def _insert_clone(document: dict, at: int, block: dict) -> None:
    if len(document["blocks"]) >= MAX_BLOCKS:
        raise DocumentError(f"a document holds at most {MAX_BLOCKS} blocks")
    document["blocks"].insert(at, block)


def _plain_lines(block: dict) -> list[str]:
    if block["type"] == "list":
        return [i.strip() for i in block["items"]]
    if block["type"] in ("heading", "paragraph", "code"):
        return block["text"].split("\n")
    raise DocumentError(f"a {block['type']} block cannot be converted")


def _convert(block: dict, op: dict) -> None:
    """Heading, paragraph, quote and lists are the same words in another shape."""
    to = _one_of(op.get("type"), ("heading", "paragraph", "list"), "type")
    lines = _plain_lines(block)
    keep = {k: block[k] for k in ("block_id", "added_by", "edited_by") if k in block}
    align = block.get("align")
    block.clear()
    block.update(keep, type=to)
    if to == "list":
        block.update(items=[line for line in lines if line.strip()] or [""], ordered=bool(op.get("ordered")))
        return
    block["text"] = "\n".join(lines)
    if align:
        block["align"] = align
    if to == "heading":
        block["level"] = int(_number(op.get("level", 1), "level", 1, 3))
    elif op.get("style") is not None:
        block["style"] = _one_of(op["style"], ("normal", "quote"), "style")


def _replaced(block: dict, find: str, replace: str) -> dict:
    out: dict[str, Any] = {}
    for key in ("text", "caption"):
        if find in str(block.get(key, "")) and not (block["type"] == "drawing" and key == "text"):
            out[key] = _text(block[key].replace(find, replace), key)
    if block["type"] == "list" and any(find in i for i in block["items"]):
        out["items"] = [_text(i.replace(find, replace), "items") for i in block["items"]]
    if block["type"] == "table" and any(find in c for r in block["rows"] for c in r):
        out["rows"] = [[_text(c.replace(find, replace), "cell", 5000) for c in r] for r in block["rows"]]
    return out


def _history(path: Path) -> Path:
    return path.with_name("history")


def _redo(path: Path) -> Path:
    return path.with_name("redo")


def _push(folder: Path, document: dict) -> None:
    folder.mkdir(exist_ok=True)
    save(folder / f"{document['version']:08d}.json", document)
    for old in sorted(folder.glob("*.json"))[:-MAX_HISTORY]:
        old.unlink()


def apply(path: Path, ops: list, actor: str, base_version: int | None = None,
          before_commit: Callable[[dict], None] | None = None) -> dict:
    """Apply all ops or none; returns the new document. ``before_commit`` may still refuse by raising."""
    if actor not in ACTORS:
        raise DocumentError("actor must be user or agent")
    if not isinstance(ops, list) or not ops or not all(isinstance(o, dict) for o in ops):
        raise DocumentError("ops must be a non-empty list of objects")
    with locked(path):
        document = load(path)
        previous = copy.deepcopy(document)
        stale = base_version != document["version"]
        for index, op in enumerate(ops):
            try:
                _apply_one(path, document, op, actor, stale)
            except DocumentError as exc:
                raise DocumentError(f"op {index}: {exc}") from None
        document["version"] += 1
        if before_commit:
            before_commit(document)
        _push(_history(path), previous)
        shutil.rmtree(_redo(path), ignore_errors=True)
        save(path, document)
    return document


def _step(path: Path, source: Path, target: Path, what: str,
          before_commit: Callable[[dict], None] | None) -> dict:
    with locked(path):
        document = load(path)
        states = sorted(source.glob("*.json"))
        if not states:
            raise DocumentError(f"nothing to {what}")
        restored = load(states[-1])
        restored["version"] = document["version"] + 1
        if before_commit:
            before_commit(restored)
        _push(target, document)
        save(path, restored)
        states[-1].unlink()
    return restored


def undo(path: Path, before_commit: Callable[[dict], None] | None = None) -> dict:
    """Restore the document as it was before the latest change. The version still only goes up."""
    return _step(path, _history(path), _redo(path), "undo", before_commit)


def redo(path: Path, before_commit: Callable[[dict], None] | None = None) -> dict:
    return _step(path, _redo(path), _history(path), "redo", before_commit)


def stats(document: dict) -> dict:
    words = 0
    for block in document["blocks"]:
        texts = [block.get("text", ""), block.get("caption", "")] + list(block.get("items", []))
        texts += [c for r in block.get("rows", []) for c in r]
        words += sum(len(re.findall(r"\w+(?:[-'’]\w+)*", t)) for t in texts)
    return {"words": words, "block_count": len(document["blocks"])}


def warnings(document: dict) -> list[str]:
    """What will probably look wrong in the exported file."""
    out, level = [], 0
    width = text_width_mm(document["settings"])
    headings = any(b["type"] == "heading" for b in document["blocks"])
    for number, block in enumerate(document["blocks"], 1):
        where = f"block {number}"
        kind = block["type"]
        if kind == "heading":
            if not block["text"].strip():
                out.append(f"{where}: the heading is empty")
            if block["level"] > level + 1:
                out.append(f"{where}: heading level {block['level']} skips a level")
            level = block["level"]
        elif kind == "toc" and not headings:
            out.append(f"{where}: the table of contents has no headings to list")
        elif kind in ("image", "drawing") and block["width_mm"] > width + 0.5:
            out.append(f"{where}: wider than the page; the export shrinks it to {width:.0f} mm")
        elif kind == "table" and len(block["rows"][0]) > 8:
            out.append(f"{where}: {len(block['rows'][0])} columns will be very narrow")
    return out
